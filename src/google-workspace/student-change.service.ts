/**
 * Student details and new students proposed in a spreadsheet (Google Workspace stage 5; owner decisions 4 and 5,
 * 2026-12-01). Nothing is applied from the spreadsheet: each proposal is a PENDING StudentChangeRequest, and an
 * Administrator approves or rejects it in the LMS.
 *
 *   NAME, SCHOOL, LEVEL, GENDER   approval goes through UsersService.update — the same rules as an Administrator's
 *                                 edit: a school change is a new claim in the student–school affiliation workflow
 *                                 (never a direct schoolId), a level change moves the division and enrolment;
 *                                 refused (409) if the student's details changed since the request was made;
 *   NEW_STUDENT                   required fields validated, the school must exist and be active, possible duplicates
 *                                 (same name) listed; approval needs the student's e-mail (an invitation is sent,
 *                                 UserProvisioningService.invite — the school becomes a PENDING claim) and, when
 *                                 duplicates were found, an explicit confirmation; the student joins the spreadsheet's
 *                                 programme. Never created automatically.
 *
 * Every proposal and decision is audited (STUDENT_CHANGE_REQUESTED / _APPROVED / _REJECTED).
 */
import { HttpStatus, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { isAdmin } from '../common/access/roles.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UserProvisioningService } from '../users/user-provisioning.service.js';
import { UsersService } from '../users/users.service.js';
import { SCHOOL_CODE, isFormula, parseGender, parseGrade, splitName } from './sheet-layout.js';

type Kind = 'NAME' | 'SCHOOL' | 'LEVEL' | 'GENDER' | 'NEW_STUDENT';
export interface ColumnResult { outcome: 'PROPOSED' | 'REJECTED'; message: string; requestId?: string }
interface SheetRef { id: string; title: string; testId: string; disciplineId: string }

/** Equal values whatever the key order (PostgreSQL jsonb does not keep the order objects were written in). */
const stable = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const person = (u: { firstName: string; lastName: string } | null | undefined) => (u ? `${u.firstName} ${u.lastName}`.trim() : null);

@Injectable()
export class StudentChangeService {
  constructor(
    private readonly prisma: PrismaService, private readonly users: UsersService, private readonly provisioning: UserProvisioningService,
    private readonly audit: AuditService,
  ) {}

  /** A school by its 6-digit code, or by an exact (case-insensitive) unique name; active only. */
  private async school(code: string | undefined, name: string | undefined): Promise<{ ok: true; school: { id: string; code: string | null; name: string } } | { ok: false; message: string }> {
    if (code !== undefined && code !== '') {
      if (!SCHOOL_CODE.test(code)) return { ok: false, message: 'A school code has exactly 6 digits.' };
      const s = await this.prisma.school.findUnique({ where: { code }, select: { id: true, code: true, name: true, isActive: true } });
      if (!s || !s.isActive) return { ok: false, message: `No active school has the code ${code}. Check the code in the LMS school list.` };
      return { ok: true, school: s };
    }
    const n = (name ?? '').trim();
    if (!n) return { ok: false, message: 'Give the school code (6 digits).' };
    const found = await this.prisma.school.findMany({ where: { name: { equals: n, mode: 'insensitive' }, isActive: true }, select: { id: true, code: true, name: true }, take: 2 });
    if (found.length === 1) return { ok: true, school: found[0] };
    return { ok: false, message: found.length ? 'Several schools have this name: type the 6-digit school code instead.' : 'No active school has this name: type its 6-digit school code.' };
  }

  /** One PENDING request per student and kind: the same proposal again returns it; a different one replaces it. */
  private async upsertPending(kind: Kind, data: { studentId: string | null; submissionId?: string | null; sheet: SheetRef; current: object; proposed: object; duplicates?: object[]; label: string; syncChangeId?: string | null }) {
    const pending = data.studentId
      ? await this.prisma.studentChangeRequest.findMany({ where: { studentId: data.studentId, kind, status: 'PENDING' } })
      : [];
    const twin = pending.find((r) => same(r.proposed, data.proposed));
    if (twin) return { id: twin.id, reused: true };
    return this.prisma.$transaction(async (tx) => {
      if (pending.length) await tx.studentChangeRequest.updateMany({ where: { id: { in: pending.map((r) => r.id) } }, data: { status: 'WITHDRAWN', decisionNote: 'Replaced by a newer value from the spreadsheet.', decidedAt: new Date() } });
      const r = await tx.studentChangeRequest.create({
        data: {
          kind, studentId: data.studentId, submissionId: data.submissionId ?? null, sheetId: data.sheet.id, testId: data.sheet.testId,
          current: data.current as Prisma.InputJsonValue, proposed: data.proposed as Prisma.InputJsonValue,
          duplicates: (data.duplicates ?? undefined) as Prisma.InputJsonValue | undefined, requestedByLabel: data.label, syncChangeId: data.syncChangeId ?? null,
        },
      });
      await this.audit.log({ actorId: null, actorRole: 'GOOGLE_SHEET', action: 'STUDENT_CHANGE_REQUESTED', entity: 'StudentChangeRequest', entityId: r.id, metadata: { kind, studentId: data.studentId, sheetId: data.sheet.id, editor: data.label, replaced: pending.map((x) => x.id) } }, tx);
      return { id: r.id, reused: false };
    });
  }

  /**
   * The identity cells of one row that changed in the spreadsheet (studentName, schoolCode, schoolName, level, gender).
   * Returns, per column, whether a request was made or why not.
   */
  async proposeForRow(p: { sheet: SheetRef; submissionId: string; studentId: string; edits: Record<string, string>; label: string }): Promise<Record<string, ColumnResult>> {
    const out: Record<string, ColumnResult> = {};
    const st = await this.prisma.user.findUnique({ where: { id: p.studentId }, select: { id: true, firstName: true, lastName: true, gender: true, gradeLevel: true, schoolId: true, role: true, school: { select: { code: true, name: true } } } });
    if (!st || st.role !== 'STUDENT') {
      for (const k of Object.keys(p.edits)) out[k] = { outcome: 'REJECTED', message: 'This account is no longer a student.' };
      return out;
    }
    const base = { studentId: st.id, submissionId: p.submissionId, sheet: p.sheet, label: p.label };
    const done = (k: string, r: { id: string; reused: boolean }, what: string) => {
      out[k] = { outcome: 'PROPOSED', requestId: r.id, message: `${what} ${r.reused ? 'already awaits' : 'sent for'} an Administrator's approval.` };
    };
    // A formula is never a student detail: refused, and left out of every proposal below.
    for (const [k, v] of Object.entries(p.edits)) {
      if (isFormula(v)) { out[k] = { outcome: 'REJECTED', message: 'Formulas are not accepted in this column; type plain text.' }; delete p.edits[k]; }
    }

    if (p.edits.studentName !== undefined) {
      const name = splitName(p.edits.studentName);
      if (!name) out.studentName = { outcome: 'REJECTED', message: 'Enter the first name(s) and the last name.' };
      else done('studentName', await this.upsertPending('NAME', { ...base, current: { firstName: st.firstName, lastName: st.lastName }, proposed: name }), 'the name change');
    }
    if (p.edits.schoolCode !== undefined || p.edits.schoolName !== undefined) {
      const found = await this.school(p.edits.schoolCode, p.edits.schoolName);
      const keys = ['schoolCode', 'schoolName'].filter((k) => p.edits[k] !== undefined);
      if (!found.ok) for (const k of keys) out[k] = { outcome: 'REJECTED', message: found.message };
      else if (found.school.id === st.schoolId) for (const k of keys) out[k] = { outcome: 'REJECTED', message: `The student is already at ${found.school.name}.` };
      else {
        const r = await this.upsertPending('SCHOOL', { ...base, current: { schoolId: st.schoolId, schoolCode: st.school?.code ?? null, schoolName: st.school?.name ?? null }, proposed: { schoolId: found.school.id, schoolCode: found.school.code, schoolName: found.school.name } });
        for (const k of keys) done(k, r, `the school change to ${found.school.name}`);
      }
    }
    if (p.edits.level !== undefined) {
      const g = parseGrade(p.edits.level);
      if (!g.ok) out.level = { outcome: 'REJECTED', message: g.message };
      else done('level', await this.upsertPending('LEVEL', { ...base, current: { gradeLevel: st.gradeLevel }, proposed: { gradeLevel: g.value } }), 'the level change');
    }
    if (p.edits.gender !== undefined) {
      const g = parseGender(p.edits.gender);
      if (!g.ok) out.gender = { outcome: 'REJECTED', message: g.message };
      else done('gender', await this.upsertPending('GENDER', { ...base, current: { gender: st.gender }, proposed: { gender: g.value } }), 'the gender correction');
    }
    return out;
  }

  /** A row typed or pasted without a row id: a NEW_STUDENT proposal when its details are complete and valid. */
  async proposeNewStudent(p: { sheet: SheetRef; texts: Record<string, string>; label: string; syncChangeId: string | null }): Promise<ColumnResult> {
    if (['studentName', 'schoolCode', 'schoolName', 'level', 'gender'].some((k) => isFormula(p.texts[k] ?? ''))) {
      return { outcome: 'REJECTED', message: 'Formulas are not accepted for a new student; type plain text.' };
    }
    const name = splitName(p.texts.studentName ?? '');
    if (!name) return { outcome: 'REJECTED', message: 'A new student needs a first and last name.' };
    const level = parseGrade(p.texts.level ?? '');
    if (!level.ok) return { outcome: 'REJECTED', message: `A new student needs a level: ${level.message}` };
    const gender = p.texts.gender ? parseGender(p.texts.gender) : null;
    if (gender && !gender.ok) return { outcome: 'REJECTED', message: gender.message };
    const school = await this.school(p.texts.schoolCode, p.texts.schoolName);
    if (!school.ok) return { outcome: 'REJECTED', message: `A new student needs an existing school: ${school.message}` };
    const dup = await this.prisma.user.findMany({
      where: { role: 'STUDENT', firstName: { equals: name.firstName, mode: 'insensitive' }, lastName: { equals: name.lastName, mode: 'insensitive' } },
      select: { id: true, username: true, firstName: true, lastName: true, gradeLevel: true, school: { select: { name: true, code: true } } }, take: 10,
    });
    const duplicates = dup.map((u) => ({ id: u.id, username: u.username, name: person(u), level: u.gradeLevel, school: u.school?.name ?? null, schoolCode: u.school?.code ?? null }));
    // The same person proposed earlier from this spreadsheet (e.g. the row was corrected): the newer row replaces it.
    const key = `${name.firstName} ${name.lastName}`.toLowerCase();
    const earlier = (await this.prisma.studentChangeRequest.findMany({ where: { kind: 'NEW_STUDENT', status: 'PENDING', sheetId: p.sheet.id } }))
      .filter((x) => { const q = x.proposed as Record<string, unknown>; return `${q.firstName} ${q.lastName}`.toLowerCase() === key; });
    if (earlier.length) {
      await this.prisma.studentChangeRequest.updateMany({
        where: { id: { in: earlier.map((x) => x.id) }, status: 'PENDING' },
        data: { status: 'WITHDRAWN', decisionNote: 'Replaced by a newer row for the same student in the spreadsheet.', decidedAt: new Date() },
      });
    }
    const r = await this.upsertPending('NEW_STUDENT', {
      studentId: null, sheet: p.sheet, label: p.label, syncChangeId: p.syncChangeId, current: {},
      proposed: { ...name, gradeLevel: level.value, gender: gender?.ok ? gender.value : null, schoolId: school.school.id, schoolCode: school.school.code, schoolName: school.school.name, programmeId: p.sheet.disciplineId, testId: p.sheet.testId },
      duplicates,
    });
    return { outcome: 'PROPOSED', requestId: r.id, message: `New student ${name.firstName} ${name.lastName} sent for an Administrator's approval${duplicates.length ? ` (${duplicates.length} possible duplicate${duplicates.length > 1 ? 's' : ''} found)` : ''}.` };
  }

  // ── Administrators ────────────────────────────────────────────────────────────────────────────────────────────

  private assertAdmin(user: AuthUser) {
    if (!isAdmin(user)) throw new AppError(HttpStatus.FORBIDDEN, 'ADMIN_ONLY', 'Only an Administrator decides on changes to students\' details and new students.');
  }

  async list(f: { status?: string; kind?: string; sheetId?: string }, user: AuthUser) {
    this.assertAdmin(user);
    const rows = await this.prisma.studentChangeRequest.findMany({
      where: { ...(f.status && { status: f.status as never }), ...(f.kind && { kind: f.kind as never }), ...(f.sheetId && { sheetId: f.sheetId }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 500,
    });
    const students = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.studentId).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true, username: true, accountStatus: true } });
    const deciders = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.decidedById).filter((x): x is string => !!x))] } }, select: { id: true, firstName: true, lastName: true } });
    const byId = new Map(students.map((s) => [s.id, s]));
    const deciderById = new Map(deciders.map((s) => [s.id, s]));
    // Owner 2026-12-23: a request about an archived account is not listed.
    return rows.filter((r) => !r.studentId || byId.get(r.studentId)?.accountStatus !== 'ARCHIVED').map((r) => ({
      id: r.id, kind: r.kind, status: r.status, studentId: r.studentId, student: r.studentId ? person(byId.get(r.studentId)) : null,
      username: r.studentId ? byId.get(r.studentId)?.username ?? null : null, sheetId: r.sheetId, testId: r.testId,
      current: r.current, proposed: r.proposed, duplicates: r.duplicates ?? [], requestedBy: r.requestedByLabel, requestedAt: r.createdAt,
      decidedBy: r.decidedById ? person(deciderById.get(r.decidedById)) : null, decidedAt: r.decidedAt, decisionNote: r.decisionNote,
    }));
  }

  async decide(id: string, decision: 'APPROVE' | 'REJECT', dto: { note?: string; email?: string; username?: string; confirmNotDuplicate?: boolean }, user: AuthUser) {
    this.assertAdmin(user);
    const r = await this.prisma.studentChangeRequest.findUnique({ where: { id } });
    if (!r) throw new AppError(HttpStatus.NOT_FOUND, 'STUDENT_CHANGE_NOT_FOUND', 'This request does not exist. Reload the page.');
    if (r.status !== 'PENDING') throw new AppError(HttpStatus.CONFLICT, 'STUDENT_CHANGE_NOT_PENDING', `This request is already ${r.status.toLowerCase()}.`);
    const caller = { id: user.id, role: user.role };
    const proposed = r.proposed as Record<string, any>;
    const current = r.current as Record<string, any>;
    let studentId = r.studentId;
    // Checks that need no change come first.
    if (decision === 'REJECT' && (!dto.note || dto.note.trim().length < 3)) throw new AppError(HttpStatus.BAD_REQUEST, 'REASON_REQUIRED', 'Give the reason for rejecting this request.');
    if (decision === 'APPROVE' && r.kind === 'NEW_STUDENT') {
      if (!dto.email) throw new AppError(HttpStatus.BAD_REQUEST, 'EMAIL_REQUIRED', 'Give the new student\'s e-mail address: the invitation to set a password is sent there.');
      const dups = Array.isArray(r.duplicates) ? (r.duplicates as unknown[]) : [];
      if (dups.length && !dto.confirmNotDuplicate) {
        throw new AppError(HttpStatus.CONFLICT, 'POSSIBLE_DUPLICATE', 'Students with the same name already exist. Check them; approve again with "not a duplicate" confirmed, or reject this request.', { duplicates: dups });
      }
    }
    // One decision at a time: the request is claimed (a 10-minute lease, so a crash never blocks it for good); two
    // Administrators deciding at once never both apply it.
    const claimed = await this.prisma.studentChangeRequest.updateMany({
      where: { id, status: 'PENDING', OR: [{ decidedAt: null }, { decidedAt: { lt: new Date(Date.now() - 10 * 60_000) } }] },
      data: { decidedById: user.id, decidedAt: new Date() },
    });
    if (!claimed.count) throw new AppError(HttpStatus.CONFLICT, 'STUDENT_CHANGE_BEING_DECIDED', 'Another Administrator is deciding this request right now. Reload the page in a moment.');
    const release = () => this.prisma.studentChangeRequest.updateMany({ where: { id, status: 'PENDING', decidedById: user.id }, data: { decidedById: null, decidedAt: null } });
    let followUp: string | null = null;
    try {
      if (decision === 'REJECT') {
        // nothing to apply
      } else if (r.kind === 'NEW_STUDENT') {
        const { user: created } = await this.provisioning.invite({
          firstName: proposed.firstName, lastName: proposed.lastName, email: dto.email, ...(dto.username && { username: dto.username }),
          role: 'STUDENT', gradeLevel: proposed.gradeLevel, schoolId: proposed.schoolId,
        } as never, caller);
        studentId = created.id;
        // The account exists now: the request is decided at once, so it is never applied twice; the remaining details
        // are completed after, and any that fails is noted on the request instead of leaving it pending.
        await this.prisma.studentChangeRequest.update({ where: { id }, data: { status: 'APPROVED', studentId, decidedById: user.id, decidedAt: new Date(), decisionNote: dto.note ?? null } });
        const notes: string[] = [];
        if (proposed.gender) await this.users.update(created.id, { gender: proposed.gender } as never, caller).catch((e) => notes.push(`gender not set (${(e as Error).message})`));
        if (proposed.programmeId) {
          try {
            if (!(await this.prisma.programmeMembership.count({ where: { userId: created.id, disciplineId: proposed.programmeId, isActive: true } }))) {
              await this.prisma.programmeMembership.create({ data: { userId: created.id, disciplineId: proposed.programmeId, source: 'MANUAL' } });
            }
          } catch (e) { notes.push(`programme not added (${(e as Error).message})`); }
        }
        if (notes.length) followUp = `Account created; to finish by hand: ${notes.join('; ')}.`.slice(0, 500);
      } else {
        const st = await this.prisma.user.findUnique({ where: { id: r.studentId! }, select: { firstName: true, lastName: true, gender: true, gradeLevel: true, schoolId: true } });
        if (!st) throw new AppError(HttpStatus.NOT_FOUND, 'STUDENT_NOT_FOUND', 'This student no longer exists.');
        const now: Record<Kind, object> = {
          NAME: { firstName: st.firstName, lastName: st.lastName }, GENDER: { gender: st.gender }, LEVEL: { gradeLevel: st.gradeLevel },
          SCHOOL: { schoolId: st.schoolId }, NEW_STUDENT: {},
        };
        const was = r.kind === 'SCHOOL' ? { schoolId: current.schoolId } : current;
        if (!same(now[r.kind as Kind], was)) {
          throw new AppError(HttpStatus.CONFLICT, 'STUDENT_CHANGED_SINCE_REQUEST', 'The student\'s details changed in the LMS after this request was made. Reject it; a new value can be proposed again.');
        }
        const data = r.kind === 'NAME' ? { firstName: proposed.firstName, lastName: proposed.lastName }
          : r.kind === 'GENDER' ? { gender: proposed.gender }
          : r.kind === 'LEVEL' ? { gradeLevel: proposed.gradeLevel }
          : { schoolId: proposed.schoolId };
        await this.users.update(r.studentId!, data as never, caller);
      }
    } catch (e) {
      await release();
      throw e;
    }
    const status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const note = [dto.note, followUp].filter(Boolean).join(' — ') || null;
    await this.prisma.studentChangeRequest.update({ where: { id }, data: { status, studentId, decidedById: user.id, decidedAt: new Date(), decisionNote: note } });
    await this.audit.log({
      actorId: user.id, actorRole: user.role, action: decision === 'APPROVE' ? 'STUDENT_CHANGE_APPROVED' : 'STUDENT_CHANGE_REJECTED', entity: 'StudentChangeRequest', entityId: id,
      metadata: { kind: r.kind, studentId, note: dto.note ?? null, ...(r.kind === 'GENDER' ? {} : { proposed }) },
    });
    if (decision === 'APPROVE' && studentId) {
      await this.prisma.googleSheet.updateMany({ where: { status: 'ACTIVE', test: { submissions: { some: { studentId } } } }, data: { dirtyAt: new Date() } });
    }
    return (await this.list({}, user)).find((x) => x.id === id);
  }
}

