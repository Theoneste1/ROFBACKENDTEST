import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards, type CanActivate } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { CSV_BOM } from '../reports/csv.js';
import { assertContactsEnabled } from './google-contacts.config.js';
import { GoogleContactsApplyService } from './google-contacts-apply.service.js';
import {
  GoogleContactsChangesQueryDto, GoogleContactsChoiceDto, GoogleContactsProposalsQueryDto, GoogleContactsRunsQueryDto, GoogleContactsSettingsDto, GoogleContactsSkipsQueryDto,
} from './google-contacts.dto.js';
import { GoogleContactsService } from './google-contacts.service.js';

/** Every administration route answers 404 FEATURE_DISABLED while GOOGLE_CONTACTS_ENABLED is not "true". */
@Injectable()
export class GoogleContactsEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}
  canActivate(): boolean {
    assertContactsEnabled(this.config);
    return true;
  }
}

/**
 * Google Contacts sync (owner 2026-12-14): connect the owner's Google Workspace account, run a dry run and read its
 * proposals. googleContacts.manage: Super Administrators only (never grantable). Tokens never leave the backend.
 */
@ApiTags('google-contacts')
@Controller('admin/google-contacts')
@UseGuards(GoogleContactsEnabledGuard)
export class GoogleContactsController {
  constructor(private readonly contacts: GoogleContactsService, private readonly applying: GoogleContactsApplyService) {}

  /** The connection, the settings still missing (names only), the latest dry run. */
  @Get()
  @RequirePermission('googleContacts.manage')
  status() {
    return this.contacts.status();
  }

  /** The Google consent page to open (one-time state, PKCE); Google then returns to the backend's callback. */
  @Post('connect')
  @HttpCode(200)
  @RequirePermission('googleContacts.manage')
  connect(@CurrentUser() user: AuthUser) {
    return this.contacts.startConnect(user);
  }

  /** Revoke the authorisation at Google and delete it here. */
  @Post('disconnect')
  @HttpCode(200)
  @RequirePermission('googleContacts.manage')
  disconnect(@CurrentUser() user: AuthUser) {
    return this.contacts.disconnect(user);
  }

  /** Start a dry run (reads only; writes nothing to Google). */
  @Post('dry-runs')
  @RequirePermission('googleContacts.manage')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  dryRun(@CurrentUser() user: AuthUser) {
    return this.contacts.startDryRun(user);
  }

  @Get('runs')
  @RequirePermission('googleContacts.manage')
  runs(@Query() q: GoogleContactsRunsQueryDto) {
    return this.contacts.runs(q);
  }

  @Get('runs/:id')
  @RequirePermission('googleContacts.manage')
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.contacts.run(id);
  }

  @Get('runs/:id/proposals')
  @RequirePermission('googleContacts.manage')
  proposals(@Param('id', ParseUUIDPipe) id: string, @Query() q: GoogleContactsProposalsQueryDto) {
    return this.contacts.proposals(id, q);
  }

  /** The proposals as a spreadsheet (CSV). */
  @Get('runs/:id/proposals.csv')
  @RequirePermission('googleContacts.manage')
  async proposalsCsv(@Param('id', ParseUUIDPipe) id: string, @Query() q: GoogleContactsProposalsQueryDto, @Res() res: Response) {
    const { filename, csv } = await this.contacts.proposalsCsv(id, q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(CSV_BOM + csv);
  }

  // ── PR 2: choices, apply, undo, automatic saving, "not saved" ─────────────────────────────────────────────────

  /** The owner's choice for entries of the latest dry run: create a new contact, rename your contact, skip, or default. */
  @Post('runs/:id/choices')
  @HttpCode(200)
  @RequirePermission('googleContacts.manage')
  choose(@Param('id', ParseUUIDPipe) id: string, @Body() body: GoogleContactsChoiceDto, @CurrentUser() user: AuthUser) {
    return this.applying.choose(id, body.ids, body.choice, user);
  }

  /** What applying this dry run would do now (create, rename, review waiting, skipped by you). */
  @Get('runs/:id/summary')
  @RequirePermission('googleContacts.manage')
  summary(@Param('id', ParseUUIDPipe) id: string) {
    return this.applying.summary(id);
  }

  /** Save the approved changes of the latest dry run in Google (in the background). */
  @Post('runs/:id/apply')
  @RequirePermission('googleContacts.manage')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  apply(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.applying.startApply(id, user);
  }

  /** What an apply (or automatic) run changed in Google. */
  @Get('runs/:id/changes')
  @RequirePermission('googleContacts.manage')
  changes(@Param('id', ParseUUIDPipe) id: string, @Query() q: GoogleContactsChangesQueryDto) {
    return this.applying.changes(id, q);
  }

  /** Undo an apply (or automatic) run: old names back, created contacts deleted (only those nobody changed since). */
  @Post('runs/:id/undo')
  @HttpCode(200)
  @RequirePermission('googleContacts.manage')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.applying.startUndo(id, user);
  }

  /** Automatic saving on or off (on: only after a first apply). */
  @Patch('settings')
  @RequirePermission('googleContacts.manage')
  settings(@Body() body: GoogleContactsSettingsDto, @CurrentUser() user: AuthUser) {
    return this.applying.setAutoSync(body.autoSync, user);
  }

  /** The people the owner chose not to save. */
  @Get('skips')
  @RequirePermission('googleContacts.manage')
  skips(@Query() q: GoogleContactsSkipsQueryDto) {
    return this.applying.skips(q);
  }

  /** Save this person again from the next dry run on. */
  @Delete('skips/:id')
  @RequirePermission('googleContacts.manage')
  removeSkip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.applying.removeSkip(id, user);
  }
}

/**
 * Google's return after the consent page (public: the browser carries no LMS token). Only the one-time state started by a
 * Super Administrator is accepted; the answer is always a redirect to the LMS page, with no token in it.
 */
@ApiTags('google-contacts')
@Controller('google-contacts/oauth')
export class GoogleContactsOAuthController {
  constructor(private readonly contacts: GoogleContactsService) {}

  @Get('callback')
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async callback(@Query('code') code: string | undefined, @Query('state') state: string | undefined, @Query('error') error: string | undefined, @Res() res: Response) {
    const to = await this.contacts.callback({ code, state, error });
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, to);
  }
}
