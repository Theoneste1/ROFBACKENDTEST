/**
 * Drive folders by path inside the connected Shared Drive, created at most once: the folder's path is a unique key in
 * GoogleDriveFolder, and before creating a folder Drive itself is searched for one with that name in that parent (so a
 * restart after a crash between "created in Drive" and "recorded here" reuses the folder instead of making a twin).
 */
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { GoogleClient } from './google-client.js';

export interface FolderContext { sharedDriveId: string; rootFolderId: string }

/** "/"-separated path segments, trimmed, empty ones dropped; "/" and control characters are never part of a name. */
export function pathSegments(path: string): string[] {
  // eslint-disable-next-line no-control-regex
  return path.split('/').map((s) => s.replace(/[\u0000-\u001F\u007F]/g, '').trim()).filter(Boolean).map((s) => s.slice(0, 120));
}

/** Fill a folder template: {year}, {programme}, {round}, {test}. */
export function fillTemplate(template: string, v: { year: number; programme: string; round: string; test: string }): string[] {
  const clean = (s: string) => s.replace(/\//g, '-');
  return pathSegments(template
    .replace(/\{year\}/g, String(v.year)).replace(/\{programme\}/g, clean(v.programme))
    .replace(/\{round\}/g, clean(v.round)).replace(/\{test\}/g, clean(v.test)));
}

@Injectable()
export class DriveFoldersService {
  constructor(private readonly prisma: PrismaService, private readonly client: GoogleClient) {}

  /** The Drive id of the folder at `segments` below the root, creating each missing level once. */
  async ensurePath(ctx: FolderContext, segments: string[]): Promise<string> {
    let parent = ctx.rootFolderId;
    const done: string[] = [];
    for (const name of segments) {
      done.push(name);
      parent = await this.ensureOne(ctx.sharedDriveId, parent, name, done.join('/'));
    }
    return parent;
  }

  private async ensureOne(sharedDriveId: string, parentId: string, name: string, pathKey: string): Promise<string> {
    const known = await this.prisma.googleDriveFolder.findUnique({ where: { sharedDriveId_pathKey: { sharedDriveId, pathKey } } });
    if (known) return known.driveFolderId;
    const google = this.client.get();
    const found = await google.findFolder(sharedDriveId, parentId, name);
    const folder = found ?? (await google.createFolder(sharedDriveId, parentId, name));
    try {
      await this.prisma.googleDriveFolder.create({ data: { sharedDriveId, pathKey, name, driveFolderId: folder.id, parentDriveFolderId: parentId } });
      return folder.id;
    } catch {
      // Another request recorded the same path first: use its folder.
      const again = await this.prisma.googleDriveFolder.findUnique({ where: { sharedDriveId_pathKey: { sharedDriveId, pathKey } } });
      if (again) return again.driveFolderId;
      throw new Error(`Could not record the Drive folder ${pathKey}.`);
    }
  }
}
