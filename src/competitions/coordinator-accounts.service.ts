/**
 * The coordinating teacher of a competition registration in the LMS (owner 2026-12-08).
 *
 *  - No account with the coordinator's e-mail: a Teacher account is created AT ONCE (no review), linked to the
 *    registration's directory school, and an invitation to choose a password is e-mailed ("Activate your account").
 *    A not-listed school has no directory school yet: the account is created when staff link the registration to one.
 *  - A Teacher account with that e-mail, not linked to the school: linked (as another school) when staff APPROVE the
 *    registration — never from the public form alone.
 *  - Any other account (a student, a coach…): nothing changes.
 *  - "Use our records" (the coordinator IS the school's primary teacher's account): nothing to do.
 *
 * The link follows the existing rule: PRIMARY when the school has no active primary and the account is active, else
 * SECONDARY (src/teachers/primary-teacher.ts). Nothing here ever fails a registration: errors are logged.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../audit/audit.service.js';
import { ActivationService, type IssuedActivation } from '../auth/activation.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { lockSchoolsForUse } from '../schools/school-usage.js';
import { RWANDA } from '../schools/school-rules.js';
import { lockSchoolPrimary, lockTeacherAccount, roleForNewLink } from '../teachers/primary-teacher.js';

/** What the LMS knows of the coordinator (registration detail). */
export type CoordinatorAccountState = 'LINKED_TO_SCHOOL' | 'TEACHER_NOT_LINKED' | 'OTHER_ROLE' | 'NO_ACCOUNT';

interface Reg {
  id: string; reference: string; schoolId: string | null; coordinatorUserId: string | null;
  coordinatorFirstName: string; coordinatorLastName: string; coordinatorEmail: string; coordinatorPhone: string;
}

const REG_SELECT = {
  id: true, reference: true, schoolId: true, coordinatorUserId: true,
  coordinatorFirstName: true, coordinatorLastName: true, coordinatorEmail: true, coordinatorPhone: true,
} as const;

@Injectable()
export class CompetitionCoordinatorAccountsService {
  private readonly logger = new Logger(CompetitionCoordinatorAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly activation: ActivationService,
    private readonly config: ConfigService,
  ) {}

  private teachersEnabled() {
    return this.config.get<string>('TEACHERS_ENABLED') === 'true';
  }

  private byEmail(email: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: { id: true, role: true },
    });
  }

  /**
   * After a registration is saved (or linked to a directory school): a Teacher account for a coordinator who has none,
   * linked to the school, and the invitation e-mail. True when an account was created. Never throws.
   */
  async createForRegistration(registrationId: string): Promise<boolean> {
    try {
      if (!this.teachersEnabled()) return false;
      const r = await this.prisma.competitionRegistration.findUnique({ where: { id: registrationId }, select: REG_SELECT });
      if (!r || !r.schoolId || r.coordinatorUserId) return false;
      if (await this.byEmail(r.coordinatorEmail)) return false;
      // A pending coach or teacher application with this e-mail would clash when decided: leave it to that decision.
      const pending = await Promise.all([
        this.prisma.teacherApplication.findFirst({ where: { email: { equals: r.coordinatorEmail, mode: 'insensitive' }, status: 'PENDING' }, select: { id: true } }),
        this.prisma.mentorRequest.findFirst({ where: { email: { equals: r.coordinatorEmail, mode: 'insensitive' }, status: 'PENDING' }, select: { id: true } }),
      ]);
      if (pending.some(Boolean)) return false;
      const issued = await this.createAccount(r, r.schoolId);
      await this.activation.send(issued);
      return true;
    } catch (e) {
      this.logger.error(`coordinator account not created for registration ${registrationId}: ${(e as Error).message}`);
      return false;
    }
  }

  private async createAccount(r: Reg, schoolId: string): Promise<IssuedActivation> {
    const username = await this.usernameFor(r.coordinatorEmail);
    return this.prisma.$transaction(async (tx) => {
      await lockSchoolsForUse(tx, [schoolId]);
      const user = await tx.user.create({
        data: {
          firstName: r.coordinatorFirstName, lastName: r.coordinatorLastName, username, email: r.coordinatorEmail.trim().toLowerCase(),
          phone: r.coordinatorPhone, country: RWANDA, role: 'TEACHER', isApproved: true, passwordHash: null, activatedAt: null,
        },
        select: { id: true },
      });
      const accountStatus = await lockTeacherAccount(tx, user.id);
      await lockSchoolPrimary(tx, [schoolId]);
      const role = await roleForNewLink(tx, schoolId, accountStatus);
      const link = await tx.teacherSchoolAssignment.create({ data: { teacherId: user.id, schoolId, assignedById: null, role }, select: { id: true } });
      await this.audit.log({
        actorId: null, action: 'COMPETITION_COORDINATOR_ACCOUNT_CREATED', entity: 'CompetitionRegistration', entityId: r.id,
        metadata: { reference: r.reference, userId: user.id, schoolId, assignmentId: link.id, role },
      }, tx);
      return this.activation.issue(user.id, 'INVITATION', null, tx);
    });
  }

  /**
   * After staff APPROVE a registration: a coordinator who is already a Teacher, not (or no longer) linked to the
   * school, is linked to it. Never throws.
   */
  async linkExistingOnApproval(registrationId: string, actor: { id: string; role: string }): Promise<boolean> {
    try {
      if (!this.teachersEnabled()) return false;
      const r = await this.prisma.competitionRegistration.findUnique({ where: { id: registrationId }, select: REG_SELECT });
      if (!r || !r.schoolId) return false;
      const user = r.coordinatorUserId
        ? await this.prisma.user.findUnique({ where: { id: r.coordinatorUserId }, select: { id: true, role: true } })
        : await this.byEmail(r.coordinatorEmail);
      if (!user || user.role !== 'TEACHER') return false;
      const schoolId = r.schoolId;
      return await this.prisma.$transaction(async (tx) => {
        const accountStatus = await lockTeacherAccount(tx, user.id);
        await lockSchoolsForUse(tx, [schoolId]);
        await lockSchoolPrimary(tx, [schoolId]);
        const existing = await tx.teacherSchoolAssignment.findUnique({ where: { teacherId_schoolId: { teacherId: user.id, schoolId } }, select: { id: true, isActive: true } });
        if (existing?.isActive) return false;
        const role = await roleForNewLink(tx, schoolId, accountStatus);
        const link = existing
          ? await tx.teacherSchoolAssignment.update({ where: { id: existing.id }, data: { isActive: true, endedAt: null, endedById: null, role, assignedById: actor.id }, select: { id: true } })
          : await tx.teacherSchoolAssignment.create({ data: { teacherId: user.id, schoolId, assignedById: actor.id, role }, select: { id: true } });
        await this.audit.log({
          actorId: actor.id, actorRole: actor.role, action: 'COMPETITION_COORDINATOR_LINKED', entity: 'CompetitionRegistration', entityId: r.id,
          metadata: { reference: r.reference, userId: user.id, schoolId, assignmentId: link.id, role, reactivated: !!existing },
        }, tx);
        return true;
      });
    } catch (e) {
      this.logger.error(`coordinator not linked for registration ${registrationId}: ${(e as Error).message}`);
      return false;
    }
  }

  /** The coordinator's place in the LMS, for the registration detail. */
  async stateOf(r: { schoolId: string | null; coordinatorUserId: string | null; coordinatorEmail: string }): Promise<CoordinatorAccountState> {
    const user = r.coordinatorUserId
      ? await this.prisma.user.findUnique({ where: { id: r.coordinatorUserId }, select: { id: true, role: true } })
      : await this.byEmail(r.coordinatorEmail);
    if (!user) return 'NO_ACCOUNT';
    if (user.role !== 'TEACHER') return 'OTHER_ROLE';
    if (!r.schoolId) return 'TEACHER_NOT_LINKED';
    const link = await this.prisma.teacherSchoolAssignment.findFirst({ where: { teacherId: user.id, schoolId: r.schoolId, isActive: true }, select: { id: true } });
    return link ? 'LINKED_TO_SCHOOL' : 'TEACHER_NOT_LINKED';
  }

  /** The users module's rule: the e-mail's name part (letters, digits, . _ -), with a number when taken. */
  private async usernameFor(email: string): Promise<string> {
    let base = email.split('@')[0].toLowerCase().replace(/\+.*$/, '').replace(/[^a-z0-9._-]/g, '.')
      .replace(/\.{2,}/g, '.').replace(/^[._-]+|[._-]+$/g, '').slice(0, 26);
    if (base.length < 3) base = `${base}user`.slice(0, 26);
    const OR = [{ username: { startsWith: base } }];
    const [users, teachers, coaches] = await Promise.all([
      this.prisma.user.findMany({ where: { OR }, select: { username: true } }),
      this.prisma.teacherApplication.findMany({ where: { OR, status: 'PENDING' }, select: { username: true } }),
      this.prisma.mentorRequest.findMany({ where: { OR, status: 'PENDING' }, select: { username: true } }),
    ]);
    const taken = new Set([...users, ...teachers, ...coaches].map((u) => u.username));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 10_000; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
    return `${base}.${Date.now().toString(36)}`;
  }
}
