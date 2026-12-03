/**
 * Account e-mails that are not tied to a one-time link: welcome, approval and
 * the "your password was changed" security notice. Queued in the outbox like
 * every other e-mail. They never contain passwords or tokens.
 */
import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { NotificationsService } from './notifications.service.js';

/**
 * What a new account can do, by role (owner 2026-11-27: coaches must not be told they follow courses, submit assignments
 * and see results — that is a student's work). Shown in the welcome e-mail when the account is ready.
 */
export function welcomeNextStep(role: string | null | undefined): string {
  switch (role) {
    case 'MENTOR':
      return 'You can now log in to prepare assignments, review your students\' work and mark tests. Your Head Coach gives you access to your courses.';
    case 'HEAD_COACH':
      return 'You can now log in to manage your programme: its students, coaches, tests and results.';
    case 'ROF_STAFF':
      return 'You can now log in to manage every Olympiad: its students, coaches, tests and results.';
    case 'TEACHER':
      return 'You can now log in to follow your students and submit test answers for them.';
    case 'ADMIN':
    case 'SUPER_ADMIN':
      return 'You can now log in to manage the platform.';
    default:
      return 'You can now log in to follow your courses, submit assignments and see your results.';
  }
}

@Injectable()
export class AccountEmailsService {
  private readonly logger = new Logger(AccountEmailsService.name);

  constructor(
    private readonly prisma:        PrismaService,
    private readonly settings:      SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The account is ready (registration without e-mail confirmation, or activation). */
  async welcome(userId: string) {
    await this.safe('welcome', async () => {
      const user = await this.user(userId);
      if (!user) return;
      const platform = await this.settings.get('platform.name');
      const pending  = !user.isApproved;
      await this.notifications.queueEmail(
        user.email,
        `Welcome to ${platform}`,
        `Welcome to ${platform}, the learning platform of the Rwanda Olympiad Foundation. ` +
          `Your account has been created with the username "${user.username}".\n\n` +
          (pending
            ? 'An administrator will review your registration. We will e-mail you as soon as it is approved, and you can then log in.'
            : welcomeNextStep(user.role)),
        {
          firstName: user.firstName, recipientId: user.id, heading: `Welcome, ${user.firstName}!`,
          ...(!pending && { link: '/login', actionLabel: 'Log in' }),
        },
      );
    });
  }

  /** An administrator approved a pending registration. */
  async approved(userId: string) {
    await this.safe('approval', async () => {
      const user = await this.user(userId);
      if (!user?.activatedAt) return; // still has to confirm their e-mail first
      await this.notifications.queueEmail(
        user.email,
        'Your account has been approved',
        `Good news: your registration has been approved. You can now log in with the username "${user.username}".`,
        { firstName: user.firstName, recipientId: user.id, link: '/login', actionLabel: 'Log in' },
      );
    });
  }

  /** Security notice after a password reset or change. */
  async passwordChanged(userId: string) {
    await this.safe('password changed', async () => {
      const user = await this.user(userId);
      if (!user) return;
      await this.notifications.queueEmail(
        user.email,
        'Your password was changed',
        `The password of your account "${user.username}" was just changed, and you have been signed out on your other devices.\n\n` +
          'If you made this change, there is nothing else to do.',
        {
          firstName: user.firstName, recipientId: user.id, link: '/forgot-password', actionLabel: 'I did not do this — reset my password',
          note: 'If you did not change your password, reset it now with the button above and tell us by replying to this e-mail.',
        },
      );
    });
  }

  /**
   * Super Admin security notice (plan §8.2, AS1/AS2): sent to EVERY active Super
   * Admin when the set of Super Admins changes (promotion, demotion, bootstrap,
   * break-glass). Names the account and the action only — never credentials.
   */
  async superAdminChanged(change: { action: string; targetUsername: string; actorUsername: string | null; reason?: string }) {
    await this.safe('super admin notice', async () => {
      const recipients = await this.prisma.user.findMany({
        where:  { role: 'SUPER_ADMIN', isActive: true },
        select: { id: true, email: true, firstName: true },
      });
      for (const r of recipients) {
        await this.notifications.queueEmail(
          r.email,
          'Super Administrator change',
          `Security notice: ${change.action} for the account "${change.targetUsername}"` +
            (change.actorUsername ? ` by "${change.actorUsername}"` : ' (operator command)') + '.' +
            (change.reason ? `\n\nReason recorded: ${change.reason}` : '') +
            '\n\nIf you did not expect this change, review the audit log immediately.',
          { firstName: r.firstName, recipientId: r.id, link: '/admin/audit', actionLabel: 'Open the audit log' },
        );
      }
    });
  }

  private user(id: string) {
    return this.prisma.user.findUnique({
      where:  { id },
      select: { id: true, email: true, firstName: true, username: true, role: true, isApproved: true, activatedAt: true, isActive: true },
    }).then((u) => (u?.isActive ? u : null));
  }

  /** An e-mail that cannot be queued must never undo the action that triggered it. */
  private async safe(what: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      this.logger.error(`Could not queue the ${what} e-mail: ${(err as Error).message}`);
    }
  }
}
