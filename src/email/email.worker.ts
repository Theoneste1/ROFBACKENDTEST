/**
 * EmailWorker — drains the EmailDelivery outbox.
 *
 * Every 10 seconds it claims a batch of due PENDING deliveries with
 * `FOR UPDATE SKIP LOCKED`, so several API instances can run it at once
 * without sending anything twice. Each claim sets `lockedAt`; a claim older
 * than 5 minutes (crashed worker) is picked up again.
 *
 * A provider limit (429: per-second rate, daily or monthly quota) is not a
 * failure: the delivery goes back to the queue without spending an attempt and
 * the worker stops sending until the pause ends, so a quota never makes mail
 * FAILED (nor wipes a one-time link that was never sent).
 *
 * Failures are retried with exponential backoff (1, 2, 4, 8 minutes) and
 * marked FAILED after MAX_ATTEMPTS; errors that retrying cannot fix (an
 * invalid address) fail at once. Each delivery's id is sent to Resend as an
 * idempotency key, so a crash between sending and recording cannot send twice. Bulk-job counters are recomputed from the
 * delivery rows (never incremented), so retries cannot double-count.
 */
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { StorageService } from '../common/storage/storage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { attachmentSource } from './attachment-sources.js';
import { MailerService } from './mailer.service.js';
import { emailSiteUrl, loadEmailBrand } from './email-brand.js';
import { SUBSCRIBED_BECAUSE, renderEmail, type EmailBrand } from './templates.js';
import { withUnsubscribe } from '../predefined-emails/predefined-email-format.js';
import { greetingFor, listUnsubscribeHeaders, unsubscribeLinks } from '../subscribers/subscriber-rules.js';

/** A document sent with an e-mail (predefined e-mails). */
type Attachment = { filename: string; content: Buffer; contentType?: string };

export const MAX_ATTEMPTS = 5;

interface ClaimedDelivery {
  id:             string;
  jobId:          string | null;
  recipientEmail: string;
  recipientId:    string | null;
  subject:        string | null;
  body:           string | null;
  html:           string | null;
  attempts:       number;
  subscriberId:   string | null;
  attachmentSource: string | null;
}

interface SubscriberOfDelivery {
  id:       string;
  status:   string;
  fullName: string | null;
}

@Injectable()
export class EmailWorker {
  private readonly logger = new Logger(EmailWorker.name);
  private running = false;
  /** Sending is paused until this time after a provider-limit answer (per instance). */
  private pausedUntil = 0;

  /** Whether a provider limit currently pauses sending on this instance. */
  get paused(): boolean {
    return Date.now() < this.pausedUntil;
  }

  constructor(
    private readonly prisma:  PrismaService,
    private readonly mailer:   MailerService,
    private readonly config:   ConfigService,
    private readonly settings: SettingsService,
    // Predefined e-mails (owner 2026-12-09): the documents a sending carries are read from storage.
    @Optional() private readonly storage?: StorageService,
  ) {}

  @Interval('email-outbox', 10_000)
  async tick() {
    if (this.config.get('WORKERS_ENABLED') === 'false' || this.running) return;
    this.running = true;
    try {
      // Keep going while full batches are found (bounded per tick).
      for (let i = 0; i < 20; i++) {
        const processed = await this.processBatch();
        if (processed < this.mailer.batchSize) break;
      }
    } catch (err) {
      this.logger.error(`Outbox processing failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Claim and send one batch. Returns the number of deliveries processed. */
  async processBatch(): Promise<number> {
    if (this.paused) return 0;
    // The timestamps are TIMESTAMP WITHOUT TIME ZONE written in UTC by Prisma, so "now" is taken in
    // UTC explicitly: comparing with NOW() would shift every back-off, pause and lock expiry by the
    // database's TimeZone offset (on a UTC+2 server a delivery deferred by 1 h would count as due).
    const claimed = await this.prisma.$queryRaw<ClaimedDelivery[]>`
      UPDATE "EmailDelivery" d
      SET "lockedAt" = (NOW() AT TIME ZONE 'UTC'), "attempts" = d."attempts" + 1
      WHERE d."id" IN (
        SELECT "id" FROM "EmailDelivery"
        WHERE "status" = 'PENDING'
          AND "nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC')
          AND ("lockedAt" IS NULL OR "lockedAt" < (NOW() AT TIME ZONE 'UTC') - INTERVAL '5 minutes')
        ORDER BY "createdAt" ASC
        LIMIT ${this.mailer.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING d."id", d."jobId", d."recipientEmail", d."recipientId", d."subject", d."body", d."html", d."attempts", d."subscriberId", d."attachmentSource"`;

    if (claimed.length === 0) return 0;

    // Bulk-job deliveries take subject/body from their job.
    const jobIds = [...new Set(claimed.map((c) => c.jobId).filter((id): id is string => !!id))];
    const jobs = new Map(
      (await this.prisma.emailJob.findMany({
        where:  { id: { in: jobIds } },
        select: {
          id: true, subject: true, body: true, html: true,
          attachments: { orderBy: { sortOrder: 'asc' }, select: { file: { select: { storageKey: true, originalName: true, mimeType: true } } } },
        },
      })).map((j) => [j.id, j]),
    );
    // Predefined e-mails (owner 2026-12-09): each sending's documents, read once per batch and attached to every delivery.
    const attachmentsOf = new Map<string, Attachment[] | null>();   // null: a document could not be read now
    for (const j of jobs.values()) {
      if (!j.attachments.length) continue;
      if (!this.storage) { attachmentsOf.set(j.id, []); continue; }
      try {
        const files: Attachment[] = [];
        for (const a of j.attachments) {
          files.push({ filename: a.file.originalName, content: await this.storage.read(a.file.storageKey, 12 * 1024 * 1024), contentType: a.file.mimeType });
        }
        attachmentsOf.set(j.id, files);
      } catch (e) {
        this.logger.error(`E-mail job ${j.id}: a document could not be read (${(e as Error).message}); its e-mails wait and retry.`);
        attachmentsOf.set(j.id, null);
      }
    }

    // Documents made at send time (owner 2026-12-11: camp letters), by their source; null: not now, retried later.
    const madeFor = new Map<string, Attachment[] | null>();
    const bySource = new Map<string, string[]>();
    for (const c of claimed) if (c.attachmentSource) bySource.set(c.attachmentSource, [...(bySource.get(c.attachmentSource) ?? []), c.id]);
    for (const [name, ids] of bySource) {
      const source = attachmentSource(name);
      try {
        const made = source ? await source(ids) : new Map<string, Attachment[] | null>();
        for (const id of ids) madeFor.set(id, source ? made.get(id) ?? null : null);
      } catch (e) {
        this.logger.error(`E-mail documents (${name}) could not be made (${(e as Error).message}); those e-mails wait and retry.`);
        for (const id of ids) madeFor.set(id, null);
      }
    }

    // E-mails to news subscribers: who they are now (a mailing is never sent to someone who unsubscribed meanwhile).
    const subscriberIds = [...new Set(claimed.map((c) => c.subscriberId).filter((id): id is string => !!id))];
    const subscribers = new Map<string, SubscriberOfDelivery>(
      subscriberIds.length === 0 ? [] : (await this.prisma.subscriber.findMany({
        where:  { id: { in: subscriberIds } },
        select: { id: true, status: true, fullName: true },
      })).map((s) => [s.id, s]),
    );

    // Administrators' bulk e-mails to accounts greet each person by first name (owner 2026-11-27).
    const accountIds = [...new Set(claimed.filter((c) => c.jobId && !c.subscriberId && c.recipientId).map((c) => c.recipientId!))];
    const firstNames = new Map(
      accountIds.length === 0 ? [] : (await this.prisma.user.findMany({ where: { id: { in: accountIds } }, select: { id: true, firstName: true } }))
        .map((u) => [u.id, u.firstName]),
    );

    // Bulk e-mails get the branded layout at send time.
    const brand = jobIds.length > 0 ? await loadEmailBrand(this.settings, this.config) : null;

    // Bounded concurrency; the mailer also paces requests to Resend's rate limit.
    const CONCURRENCY = 5;
    for (let i = 0; i < claimed.length; i += CONCURRENCY) {
      await Promise.all(claimed.slice(i, i + CONCURRENCY).map((d) =>
        this.deliver(d, d.jobId ? jobs.get(d.jobId) : undefined, brand, d.subscriberId ? subscribers.get(d.subscriberId) ?? null : undefined,
          d.recipientId ? firstNames.get(d.recipientId) ?? null : null, d.jobId ? attachmentsOf.get(d.jobId) : madeFor.has(d.id) ? madeFor.get(d.id) : undefined)));
    }

    for (const jobId of jobIds) await this.refreshJob(jobId);
    return claimed.length;
  }

  /**
   * `subscriber`: undefined for e-mails to accounts and addresses; for an e-mail to a news subscriber, that subscriber
   * (null when they no longer exist). A mailing is rendered for its subscriber (greeting, unsubscribe link in the
   * footer) and both carry the List-Unsubscribe headers.
   */
  private async deliver(
    d: ClaimedDelivery, job: { subject: string; body: string; html?: string | null } | undefined, brand: EmailBrand | null, subscriber?: SubscriberOfDelivery | null,
    firstName: string | null = null, attachments?: Attachment[] | null,
  ) {
    // Never sent without its documents: wait 5 minutes and try again (the attempt is not spent).
    if (attachments === null) return this.defer(d, Date.now() + 5 * 60_000, 'A document of this e-mail could not be read; retrying.');
    let headers: Record<string, string> | undefined;
    let personal: { text: string; html: string } | null = null;
    // An administrator's e-mail to an account: "Hello <first name>," like every other e-mail (owner 2026-11-27).
    // A predefined e-mail (job.html) is sent exactly as its sender previewed it.
    if (subscriber === undefined && job && !job.html && brand && d.body === null) {
      personal = renderEmail({ heading: job.subject, body: job.body, greeting: greetingFor(firstName) }, brand);
    }
    if (subscriber !== undefined) {
      if (d.jobId && subscriber?.status !== 'ACTIVE') {
        await this.prisma.emailDelivery.update({
          where: { id: d.id },
          data:  { status: 'FAILED', errorMessage: 'Not sent: the subscriber unsubscribed before it was sent.', lockedAt: null, attemptedAt: new Date() },
        });
        return;
      }
      const links = unsubscribeLinks({
        secret: this.config.get<string>('JWT_SECRET') ?? '', appUrl: emailSiteUrl(this.config.get<string>('APP_URL')), apiPublicUrl: this.config.get<string>('API_PUBLIC_URL'),
      }, d.subscriberId!);
      headers = listUnsubscribeHeaders(links);
      if (job && brand && d.body === null) {
        // A predefined e-mail (owner 2026-12-09) keeps its layout; its unsubscribe line is added at the end.
        personal = job.html
          ? (links.pageUrl ? withUnsubscribe(job.html, job.body, links.pageUrl, SUBSCRIBED_BECAUSE) : { html: job.html, text: job.body })
          : renderEmail({ heading: job.subject, body: job.body, greeting: greetingFor(subscriber?.fullName), unsubscribeUrl: links.pageUrl }, brand);
      }
    }
    const subject = d.subject ?? job?.subject;
    const body    = d.body    ?? personal?.text ?? job?.body;
    const html    = d.html    ?? personal?.html ?? job?.html ?? (job && brand ? renderEmail({ heading: job.subject, body: job.body }, brand).html : null);

    if (!subject || !body) {
      await this.prisma.emailDelivery.update({
        where: { id: d.id },
        data:  { status: 'FAILED', errorMessage: 'Missing subject or body.', lockedAt: null, attemptedAt: new Date() },
      });
      return;
    }

    // Paused by a limit met earlier in this batch: back to the queue, attempt not spent.
    if (this.paused) return this.defer(d, this.pausedUntil, null);

    const result = await this.mailer.sendOne({
      to: d.recipientEmail, subject, text: body, html, idempotencyKey: `email-delivery/${d.id}`, ...(headers && { headers }),
      ...(attachments?.length && { attachments }),
    });

    if (result.deferMs) {
      this.pausedUntil = Math.max(this.pausedUntil, Date.now() + result.deferMs);
      return this.defer(d, this.pausedUntil, result.error);
    }

    if (result.accepted) {
      await this.prisma.emailDelivery.update({
        where: { id: d.id },
        // Individual e-mails may carry one-time links (password reset,
        // activation): their text is not kept once delivered.
        data:  { status: 'SENT', messageId: result.messageId, errorMessage: null, lockedAt: null, attemptedAt: new Date(), ...(!d.jobId && { body: null, html: null }) },
      });
      return;
    }

    const giveUp = result.permanent || d.attempts >= MAX_ATTEMPTS;
    const backoffMs = 60_000 * 2 ** (d.attempts - 1);
    await this.prisma.emailDelivery.update({
      where: { id: d.id },
      data: {
        status:        giveUp ? 'FAILED' : 'PENDING',
        ...(giveUp && !d.jobId && { body: null, html: null }),
        errorMessage:  result.error?.slice(0, 1000),
        lockedAt:      null,
        attemptedAt:   new Date(),
        nextAttemptAt: new Date(Date.now() + backoffMs),
      },
    });
  }

  /** Re-queue a claimed delivery without counting the attempt. */
  private async defer(d: ClaimedDelivery, until: number, error: string | null) {
    await this.prisma.emailDelivery.update({
      where: { id: d.id },
      data:  {
        status: 'PENDING', attempts: Math.max(d.attempts - 1, 0), lockedAt: null, nextAttemptAt: new Date(until),
        ...(error && { errorMessage: error.slice(0, 1000) }),
      },
    });
  }

  /** Recompute a bulk job's counters and status from its deliveries. */
  async refreshJob(jobId: string) {
    const groups = await this.prisma.emailDelivery.groupBy({
      by:     ['status'],
      where:  { jobId },
      _count: { _all: true },
    });
    const count = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
    const sent = count('SENT'), failed = count('FAILED'), pending = count('PENDING');

    const status =
      pending > 0          ? 'IN_PROGRESS' :
      failed === 0         ? 'COMPLETED'   :
      sent === 0           ? 'FAILED'      :
                             'PARTIAL_FAILURE';

    await this.prisma.emailJob.update({
      where: { id: jobId },
      data:  {
        sentCount:   sent,
        failedCount: failed,
        status,
        completedAt: pending === 0 ? new Date() : null,
      },
    });
  }
}
