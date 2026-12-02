import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import {
  AddCollaboratorDto, CandidateTestsQueryDto, ConnectGoogleWorkspaceDto, CreateSheetDto, DisconnectQueryDto, EditableGroupsDto,
  PaperCopiesQueryDto, ResolveSyncChangeDto, SheetsQueryDto, SheetStatusDto, SyncChangesQueryDto, SyncRunsQueryDto, UpdateCollaboratorDto,
} from './google-workspace.dto.js';
import { GoogleWorkspaceEnabledGuard } from './google-workspace.guard.js';
import { GoogleWorkspaceService } from './google-workspace.service.js';
import { PaperCopyService } from './paper-copy.service.js';
import { SheetSyncService } from './sheet-sync.service.js';

/**
 * Google Workspace integration (2027-01; owner decisions 2026-12-01): the ROF Shared Drive connection, spreadsheets
 * per examination / year / round, editable column groups and collaborators. Super Administrators only
 * (settings.manageSystem). Off until GOOGLE_WORKSPACE_ENABLED=true (404 FEATURE_DISABLED).
 */
@ApiTags('Admin · Google Workspace')
@Controller('admin/google-workspace')
@UseGuards(GoogleWorkspaceEnabledGuard)
export class GoogleWorkspaceController {
  constructor(private readonly gws: GoogleWorkspaceService, private readonly papers: PaperCopyService, private readonly sync: SheetSyncService) {}

  /** Connection, credentials and data-protection state, and the totals. */
  @Get()
  @RequirePermission('settings.manageSystem')
  overview() {
    return this.gws.overview();
  }

  /** Connect (or reconnect) the Shared Drive; the service account must already be a member. */
  @Put('connection')
  @RequirePermission('settings.manageSystem')
  connect(@Body() dto: ConnectGoogleWorkspaceDto, @CurrentUser() user: AuthUser) {
    return this.gws.connect(dto, user);
  }

  /** Disconnect: synchronisation and copying stop; nothing in Drive is deleted (?revokeAccess=true also removes collaborators' access). */
  @Delete('connection')
  @RequirePermission('settings.manageSystem')
  disconnect(@Query() q: DisconnectQueryDto, @CurrentUser() user: AuthUser) {
    return this.gws.disconnect(q.revokeAccess === 'true', user);
  }

  /** Published examinations a spreadsheet can be made for. */
  @Get('tests')
  @RequirePermission('settings.manageSystem')
  tests(@Query() q: CandidateTestsQueryDto) {
    return this.gws.candidateTests(q.programmeId);
  }

  @Get('sheets')
  @RequirePermission('settings.manageSystem')
  sheets(@Query() q: SheetsQueryDto) {
    return this.gws.listSheets(q);
  }

  /** Create a spreadsheet for one examination, year and round; it is generated in the background (status GENERATING). */
  @Post('sheets')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('settings.manageSystem')
  createSheet(@Body() dto: CreateSheetDto, @CurrentUser() user: AuthUser) {
    return this.gws.createSheet(dto, user);
  }

  @Get('sheets/:id')
  @RequirePermission('settings.manageSystem')
  sheet(@Param('id', ParseUUIDPipe) id: string) {
    return this.gws.getSheet(id);
  }

  /** Generate again (after a failure, or after the examination's questions changed). */
  @Post('sheets/:id/regenerate')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('settings.manageSystem')
  regenerate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.gws.regenerate(id, user);
  }

  /** Which column groups (IDENTITY, MARKS, CAMP, REMARKS) accept edits from the spreadsheet. */
  @Put('sheets/:id/columns')
  @RequirePermission('settings.manageSystem')
  columns(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EditableGroupsDto, @CurrentUser() user: AuthUser) {
    return this.gws.setEditableGroups(id, dto, user);
  }

  /** Pause or resume one spreadsheet's synchronisation. */
  @Patch('sheets/:id/status')
  @RequirePermission('settings.manageSystem')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SheetStatusDto, @CurrentUser() user: AuthUser) {
    return this.gws.setStatus(id, dto.status, user);
  }

  @Get('sheets/:id/collaborators')
  @RequirePermission('settings.manageSystem')
  collaborators(@Param('id', ParseUUIDPipe) id: string) {
    return this.gws.listCollaborators(id);
  }

  /** Share the spreadsheet (Viewer, Commenter or Editor) and its papers folder (Viewer) with one Google account. */
  @Post('sheets/:id/collaborators')
  @RequirePermission('settings.manageSystem')
  addCollaborator(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddCollaboratorDto, @CurrentUser() user: AuthUser) {
    return this.gws.addCollaborator(id, dto, user);
  }

  @Patch('sheets/:id/collaborators/:collaboratorId')
  @RequirePermission('settings.manageSystem')
  updateCollaborator(@Param('id', ParseUUIDPipe) id: string, @Param('collaboratorId', ParseUUIDPipe) cid: string, @Body() dto: UpdateCollaboratorDto, @CurrentUser() user: AuthUser) {
    return this.gws.updateCollaborator(id, cid, dto, user);
  }

  /** Remove the person's access to the spreadsheet and its papers folder. */
  @Delete('sheets/:id/collaborators/:collaboratorId')
  @RequirePermission('settings.manageSystem')
  removeCollaborator(@Param('id', ParseUUIDPipe) id: string, @Param('collaboratorId', ParseUUIDPipe) cid: string, @CurrentUser() user: AuthUser) {
    return this.gws.removeCollaborator(id, cid, user);
  }

  // ── Papers in Drive (stage 2) ─────────────────────────────────────────────────────────────────────────────────

  /** The Drive copies of this spreadsheet's papers: status, origin (paper, version, page files, SHA-256), link, errors. */
  @Get('sheets/:id/papers')
  @RequirePermission('settings.manageSystem')
  paperCopies(@Param('id', ParseUUIDPipe) id: string, @Query() q: PaperCopiesQueryDto) {
    return this.papers.list(id, q.status);
  }

  /** Initial backfill (or catch-up): every submitted paper of the examination is copied in the background. */
  @Post('sheets/:id/papers/backfill')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('settings.manageSystem')
  backfillPapers(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.papers.backfill(id, user);
  }

  /** Check every Drive copy still exists (copy again if not) and rewrite the Paper links. */
  @Post('sheets/:id/papers/reconcile')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('settings.manageSystem')
  reconcilePapers(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.papers.reconcile(id, user);
  }

  /** Retry one failed or skipped copy. */
  @Post('papers/:copyId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('settings.manageSystem')
  retryPaper(@Param('copyId', ParseUUIDPipe) copyId: string, @CurrentUser() user: AuthUser) {
    return this.papers.retry(copyId, user);
  }
  // ── Synchronisation (stage 3) ─────────────────────────────────────────────────────────────────────────────────

  /** Synchronise one spreadsheet now (reads it, applies / reverts edits, writes LMS changes); returns the run. */
  @Post('sheets/:id/sync')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('settings.manageSystem')
  syncSheet(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.sync.syncNow(id, user);
  }

  /** Reconcile every active spreadsheet with the LMS now (in the background). */
  @Post('sync/reconcile')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('settings.manageSystem')
  reconcileAll(@CurrentUser() user: AuthUser) {
    return this.sync.reconcileNow(user);
  }

  /** Synchronisation runs (newest first). */
  @Get('sync/runs')
  @RequirePermission('settings.manageSystem')
  syncRuns(@Query() q: SyncRunsQueryDto) {
    return this.sync.runs(q);
  }

  /** Changes found in spreadsheets and what happened to each (applied, proposed, refused, reverted, conflict, failed). */
  @Get('sync/changes')
  @RequirePermission('settings.manageSystem')
  syncChanges(@Query() q: SyncChangesQueryDto) {
    return this.sync.changes(q);
  }

  /** Resolve a conflict or a failed change: keep the LMS value, or apply the spreadsheet's (camp and remarks only). */
  @Post('sync/changes/:changeId/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('settings.manageSystem')
  resolveChange(@Param('changeId', ParseUUIDPipe) changeId: string, @Body() dto: ResolveSyncChangeDto, @CurrentUser() user: AuthUser) {
    return this.sync.resolve(changeId, dto.action, dto.note, user);
  }
}
