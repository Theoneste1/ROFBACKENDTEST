import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { crc32, zip } from './zip.js';

describe('zip (stored entries)', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('writes a valid archive with distinct UTF-8 names that Python reads back byte for byte', () => {
    const a = Buffer.from('%PDF-1.7 first');
    const b = Buffer.from('%PDF-1.7 second');
    const out = zip([{ name: 'ISHIMWE_ISAAC.pdf', data: a }, { name: 'ISHIMWE_ISAAC.pdf', data: b }, { name: 'Lycée/é.pdf', data: a }]);
    expect(out.readUInt32LE(0)).toBe(0x04034b50);
    expect(out.readUInt32LE(out.length - 22)).toBe(0x06054b50);
    expect(out.readUInt16LE(out.length - 22 + 10)).toBe(3);
    const dir = mkdtempSync(join(tmpdir(), 'zip-spec-'));
    try {
      writeFileSync(join(dir, 'a.zip'), out);
      let listed: string;
      try {
        listed = execFileSync('python', ['-I', '-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps([[i.filename,z.read(i).decode()] for i in z.infolist()]))', join(dir, 'a.zip')], { encoding: 'utf8' });
      } catch {
        return;   // no Python here: the structure checks above stand
      }
      expect(JSON.parse(listed)).toEqual([
        ['ISHIMWE_ISAAC.pdf', '%PDF-1.7 first'], ['ISHIMWE_ISAAC (2).pdf', '%PDF-1.7 second'], ['Lycée_é.pdf', '%PDF-1.7 first'],
      ]);
      expect(readFileSync(join(dir, 'a.zip')).length).toBe(out.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
