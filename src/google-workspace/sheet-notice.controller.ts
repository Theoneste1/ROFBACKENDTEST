import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { AppError } from '../common/errors/app-error.js';
import { Public } from '../common/decorators/public.decorator.js';
import { SheetNoticeDto } from './google-workspace.dto.js';
import { GoogleWorkspaceEnabledGuard } from './google-workspace.guard.js';
import { SheetSyncService } from './sheet-sync.service.js';
import { noticeSignature, signatureMatches } from './sync-rules.js';

const WINDOW_SECONDS = 300;

/**
 * The optional Apps Script change notice (stage 3): "spreadsheet X changed", signed with GOOGLE_SHEETS_NOTIFY_SECRET
 * (HMAC-SHA256 over timestamp.spreadsheetId.nonce.editor), within 5 minutes, each nonce once. It carries NO cell
 * values — the backend reads the spreadsheet itself — so even a leaked secret only makes the LMS look sooner.
 * 404 FEATURE_DISABLED while the integration or the secret is not configured; 401 for a bad or expired signature;
 * otherwise 202, whether or not the spreadsheet is known (nothing is revealed).
 */
@ApiTags('Integrations · Google Sheets')
@Controller('integrations/google-sheets')
@UseGuards(GoogleWorkspaceEnabledGuard)
export class SheetNoticeController {
  private readonly seen = new Map<string, number>();

  constructor(private readonly sync: SheetSyncService, private readonly config: ConfigService) {}

  @Post('notice')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async notice(@Body() dto: SheetNoticeDto) {
    const secret = String(this.config.get('GOOGLE_SHEETS_NOTIFY_SECRET') ?? '');
    if (secret.length < 32) throw new AppError(HttpStatus.NOT_FOUND, 'FEATURE_DISABLED', 'Change notices are not configured on this server.');
    const ts = Number(dto.timestamp);
    const now = Math.floor(Date.now() / 1000);
    const bad = () => new AppError(HttpStatus.UNAUTHORIZED, 'NOTICE_SIGNATURE_INVALID', 'The change notice is not signed correctly or has expired.');
    if (!Number.isInteger(ts) || Math.abs(now - ts) > WINDOW_SECONDS) throw bad();
    if (!signatureMatches(noticeSignature(secret, dto), dto.signature)) throw bad();
    for (const [k, t] of this.seen) if (t < now - WINDOW_SECONDS) this.seen.delete(k);
    if (this.seen.has(dto.nonce)) return { accepted: true };   // a replay: already handled
    this.seen.set(dto.nonce, ts);
    await this.sync.notice(dto.spreadsheetId, dto.editor || null);
    return { accepted: true };
  }
}
