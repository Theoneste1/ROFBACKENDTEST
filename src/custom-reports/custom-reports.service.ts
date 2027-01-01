/**
 * Custom reports (owner 2026-11-22): Administrators build reports from live records — a source, its columns in
 * order, filters, sort — preview them, save them, and share each one with users or roles, each grant with its own
 * levels: view, download, edit ("all" = the three).
 *
 *  - Building (create, preview, any report, any grant): reports.build (Administrators). The creator of a report has
 *    every level on it and manages its grants.
 *  - Shared: a user's levels on a report are the union of their own grant and their role's grant. Students never
 *    receive reports (a grant to a student or to STUDENT is refused).
 *  - Every level is enforced here, on every call (view: open and run; download: export; edit: change and preview).
 *  - Rows stay within the viewer's own scope (an Administrator: every account; a Head Coach: the members of the
 *    programmes they head; a Coach: the students of their programmes or taught divisions; a Teacher: the students of
 *    their schools). A report shared with someone shows them what it contains (see the last point below).
 *  - Exports (CSV, Excel, PDF with ROF formatting) are capped and audited; changes to a report and its grants are audited.
 *  - Sharing (owner 2026-11-28): a grant names a user, a role or a SCHOOL (its teachers with an active assignment), may
 *    EXPIRE, and is REVOKED rather than deleted (kept for the history; granting again clears it). An expired or revoked
 *    grant gives nothing. Every view and download is recorded (access log). A grant never widens the rows: the source's
 *    scope still applies (test submissions: Coaches never, for blind marking).
 *  - Shared reports show everything they contain (owner 2026-12-03, replacing "a grant never widens the rows"): someone
 *    who has a report through a live grant sees its rows and columns as the person who last saved it does (personal
 *    data and bank details included), never more than that report; school grants still limit the rows to those schools,
 *    and Super Administrator accounts stay hidden from everyone else. See authorityFor.
 */

/** A grant as the access rules read it. */
type GrantRow = { userId: string | null; role: Role | null; schoolId?: string | null; canView: boolean; canDownload: boolean; canEdit: boolean; expiresAt?: Date | null; revokedAt?: Date | null };
/** A grant gives something: not revoked, not expired. */
export const grantLive = (g: { expiresAt?: Date | null; revokedAt?: Date | null }, now = Date.now()) =>
  !g.revokedAt && (!g.expiresAt || g.expiresAt.getTime() > now);
import { DecisionNotificationsService } from '../decision-notifications/decision-notifications.service.js';
import { DecisionEvents, type ReportSharedPayload } from '../decision-notifications/decision-content.js';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { AuditService } from '../audit/audit.service.js';
import { CampInvitationsService } from '../camp-invitations/camp-invitations.service.js';
import { CampPortalService } from '../camp-invitations/camp-portal.service.js';
import { CAMP_FILE_COLUMN, withReport } from './report-sources-camp.js';
import { PermissionService } from '../auth/permission.service.js';
import { APP_ROLES } from '../auth/permissions.js';
import { schoolStudentsWhere } from '../common/access/access.service.js';
import type { AuthUser } from '../common/auth-user.js';
import { isAdmin, isCoach, isHeadCoach, isSuperAdmin, isTeacher, seesPersonalData } from '../common/access/roles.js';
import { HIDDEN_ROLE, isHiddenAccount, seesSuperAdmins, visibleUsersWhere } from '../common/access/super-admin-privacy.js';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma, Role } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegistrationDataService } from '../registration-data/registration-data.service.js';
import { REGISTRATION_VIEW_SOURCE, linkedViewId } from '../registration-data/registration-view-report.js';
import { toCsv } from '../reports/csv.js';
import { activeSchoolsOf } from '../teachers/teacher-scope.js';

/** The SystemSetting key holding the ids of the reports saved as templates (owner 2026-11-25). */
const TEMPLATES_KEY = 'reports.templateIds';

/** The part of a Prisma delegate a report uses (every source's table has these). */
interface ReportTable {
  findMany(args: { where: object; select: object; orderBy: object[]; skip?: number; take?: number }): Promise<unknown[]>;
  count(args: { where: object }): Promise<number>;
}
import {
  cells, definitionOrder, definitionProblems, definitionWhere, FILTER_OPS, searchWhere, SOURCES, usesProtected, mayUseField, type ProtectedAccess, type ReportDefinition, type SourceDef,
} from './report-sources.js';
import type { ReportGrantDto, SaveReportDto } from './custom-reports.dto.js';
import { cellText, documentCell, renderPdf, renderXlsx, type Cell, type ReportDocument, type SummaryGroup } from './report-documents.js';
import { NOT_ARCHIVED } from '../users/not-archived.js';

export const EXPORT_MAX_ROWS = 20_000;
const PERSON = { select: { id: true, firstName: true, lastName: true, username: true } } as const;

export interface Levels {
  view: boolean; download: boolean; edit: boolean; manage: boolean;
  /**
   * Access through school grants only (owner 2026-11-28): the rows are further limited to the students of THOSE schools
   * (a teacher of schools A and B with a report shared with school A sees A's students only). Absent: no such limit.
   */
  onlySchools?: string[];
}
const NONE: Levels = { view: false, download: false, edit: false, manage: false };
const ALL: Levels = { view: true, download: true, edit: true, manage: true };

const notFound = () => new NotFoundException('Report not found.');

/** Administrators' sources whose rows are about one person, and that person's relation (Super Administrator privacy). */
const PERSON_RELATION: Readonly<Record<string, string>> = { ACTIVITY: 'user', PROGRAMME_MEMBERS: 'user', CAMP_INVITATIONS: 'student' };

/** Protected fields this viewer may use (owner 2027-01-01): all for the Super Admin, personal data for Administrators, none otherwise. */
const protectedAccess = (u: AuthUser): ProtectedAccess => (isSuperAdmin(u) ? 'all' : seesPersonalData(u) ? 'personal' : 'none');

/** A field's fixed values as offered to this viewer: the SUPER_ADMIN role only to a Super Administrator. */
function visibleValues(values: readonly string[] | undefined, viewer: AuthUser): readonly string[] | null {
  if (!values) return null;
  return seesSuperAdmins(viewer) ? values : values.filter((v) => v !== HIDDEN_ROLE);
}
const editInRegistration = () => new AppError(HttpStatus.CONFLICT, 'EDIT_IN_REGISTRATION_DATA',
  'This report is a saved view of Registration data: change its filters and columns there, and the report follows.');
const forbidden = (level: string) => new AppError(HttpStatus.FORBIDDEN, 'REPORT_ACCESS_DENIED', `You may not ${level} this report.`);

/** Reports whose students may be invited to a camp (owner 2027-01-01). */
const STUDENT_REPORT_SOURCES: readonly string[] = ['STUDENTS', 'USERS'];

/** Where a person's portal opens a report (owner 2027-01-01: the link in "a report was shared with you"). */
export function reportPathFor(role: string, reportId: string): string {
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') return `/admin/custom-reports/${reportId}`;
  if (role === 'TEACHER') return `/teacher/reports/${reportId}`;
  return `/mentor/reports/${reportId}`;
}

@Injectable()
export class CustomReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
    private readonly registration: RegistrationDataService,
    private readonly campPortal: CampPortalService,
    private readonly campInvitations: CampInvitationsService,
    private readonly notices: DecisionNotificationsService,
  ) {}

  private builds(viewer: AuthUser) {
    return this.permissions.has(viewer, 'reports.build');
  }

  /** The viewer's levels on a report: everything for a builder or its creator; else their grants (user and role). */
  levels(report: { createdById: string | null; grants: GrantRow[]; source?: string }, viewer: AuthUser, schools: ReadonlySet<string> = new Set()): Levels {
    // A Registration data view shared through Reports (owner 2026-12-15): managed by its creator and the holders of
    // registrationData.manage only — never every report builder — and never changed here (it follows the saved view).
    const regView = report.source === REGISTRATION_VIEW_SOURCE;
    if (regView && (report.createdById === viewer.id || this.permissions.has(viewer, 'registrationData.manage'))) return { ...ALL, edit: false };
    if (!regView && (this.builds(viewer) || report.createdById === viewer.id)) return ALL;
    // Live grants only (not revoked, not expired): the viewer's own, their role's, or (a Teacher) one of their schools'.
    const mine = report.grants.filter((g) => grantLive(g)
      && (g.userId === viewer.id || g.role === viewer.role || (!!g.schoolId && viewer.role === 'TEACHER' && schools.has(g.schoolId))));
    if (!mine.length || viewer.role === 'STUDENT') return NONE;
    const edit = !regView && mine.some((g) => g.canEdit);
    const levels: Levels = { view: edit || mine.some((g) => g.canView || g.canDownload), download: mine.some((g) => g.canDownload), edit, manage: false };
    // Only school grants apply: the rows are limited to those schools' students (never a widening; an intersection).
    if (mine.every((g) => !!g.schoolId)) levels.onlySchools = [...new Set(mine.map((g) => g.schoolId!))];
    return levels;
  }

  /**
   * Which rows of the source the viewer may see (see the file header). Administrators' sources (schools, learning,
   * applications, administration): Administrators only — anyone else sees none, even of a report shared with them;
   * banking information: the Super Admin only.
   */
  private async scopeFor(viewer: AuthUser, src: SourceDef): Promise<object> {
    if (src.superAdminOnly) return viewer.role === 'SUPER_ADMIN' ? {} : { [src.idField ?? 'id']: { in: [] } };
    if (src.scope === 'admin') {
      const rows = isAdmin(viewer) ? {} : { [src.idField ?? 'id']: { in: [] } };
      // Super Administrator privacy (owner 2026-11-28): a source whose rows are about a person never shows a Super
      // Administrator to anyone else.
      const person = Object.hasOwn(PERSON_RELATION, src.key) ? PERSON_RELATION[src.key] : null;
      return person ? { AND: [rows, { [person]: visibleUsersWhere(viewer) }] } : rows;
    }
    if (src.scope === 'submissions') return this.submissionScope(viewer);
    return this.peopleScope(viewer);
  }

  /**
   * Which test answers the viewer may see (owner 2026-11-28): Administrators every one; a Head Coach those of the
   * subjects of their programmes; a Teacher those of the students of their schools; a Coach (since 2026-11-29) those of their subjects; a Student never.
   */
  private async submissionScope(viewer: AuthUser): Promise<Prisma.TestSubmissionWhereInput> {
    if (isAdmin(viewer)) return { student: visibleUsersWhere(viewer) };
    if (isHeadCoach(viewer)) {
      const ids = (await this.prisma.programmeMembership.findMany({ where: { userId: viewer.id, isActive: true }, select: { disciplineId: true } })).map((m) => m.disciplineId);
      return ids.length ? { test: { disciplineId: { in: ids } }, student: NOT_ARCHIVED } : { id: { in: [] } };
    }
    // SR-1: a Teacher sees only ACTIVE students (and so never an archived one, owner 2026-12-23).
    if (isTeacher(viewer)) return { student: { AND: [schoolStudentsWhere(await activeSchoolsOf(this.prisma, viewer.id)), { accountStatus: 'ACTIVE' }] } };
    // Owner 2026-11-29 (blind marking turned off: coaches see names and schools): a Coach sees the answers of the subjects
    // of their programmes (unless seeing students was taken away there) and of the subjects they are authorised to mark.
    if (isCoach(viewer)) {
      const [programmes, authorised] = await Promise.all([
        this.prisma.programmeMembership.findMany({
          where: { userId: viewer.id, isActive: true, discipline: { coachRestrictions: { none: { coachId: viewer.id, capability: 'STUDENTS', liftedAt: null } } } },
          select: { disciplineId: true },
        }),
        this.prisma.markerAuthorization.findMany({ where: { coachId: viewer.id, revokedAt: null }, select: { disciplineId: true } }),
      ]);
      const ids = [...new Set([...programmes, ...authorised].map((m) => m.disciplineId))];
      return ids.length ? { test: { disciplineId: { in: ids } }, student: NOT_ARCHIVED } : { id: { in: [] } };
    }
    return { id: { in: [] } };
  }

  /** The schools whose grants apply to the viewer (a Teacher's active schools; nobody else's). */
  private async schoolsOf(viewer: AuthUser): Promise<Set<string>> {
    return new Set(viewer.role === 'TEACHER' ? await activeSchoolsOf(this.prisma, viewer.id) : []);
  }

  /** Which accounts the viewer may see in a people report (a Super Administrator: only for a Super Administrator). */
  private async peopleScope(viewer: AuthUser): Promise<Prisma.UserWhereInput> {
    if (isAdmin(viewer)) return visibleUsersWhere(viewer);
    if (isHeadCoach(viewer) || isCoach(viewer)) {
      const [programmes, taught] = await Promise.all([
        // A Coach: only programmes where seeing the students was not taken away (owner 2026-11-23).
        this.prisma.programmeMembership.findMany({
          where: { userId: viewer.id, isActive: true, ...(viewer.role === 'MENTOR' && { discipline: { coachRestrictions: { none: { coachId: viewer.id, capability: 'STUDENTS', liftedAt: null } } } }) },
          select: { disciplineId: true },
        }),
        this.prisma.mentorAssignment.findMany({ where: { mentorId: viewer.id, isActive: true }, select: { divisionId: true } }),
      ]);
      const ids = programmes.map((p) => p.disciplineId);
      const members: Prisma.UserWhereInput = { programmeMemberships: { some: { isActive: true, disciplineId: { in: ids } } } };
      // A Head Coach: the members of their programmes; a Coach: the students of them, or of the divisions they teach.
      // Owner 2026-12-23: never an archived account.
      if (isHeadCoach(viewer)) return ids.length ? { AND: [members, NOT_ARCHIVED] } : { id: { in: [] } };
      return { role: 'STUDENT', ...NOT_ARCHIVED, OR: [members, { divisionId: { in: taught.map((t) => t.divisionId) } }] };
    }
    // SR-1: a Teacher sees only ACTIVE students.
    if (isTeacher(viewer)) return { AND: [schoolStudentsWhere(await activeSchoolsOf(this.prisma, viewer.id)), { accountStatus: 'ACTIVE' }] };
    return { id: { in: [] } };
  }

  private async load(id: string, viewer: AuthUser) {
    const r = await this.prisma.customReport.findFirst({
      where: { id, deletedAt: null, source: { not: 'MARKS_TEMPLATE' } },
      include: { grants: true, createdBy: PERSON },
    });
    if (!r) throw notFound();
    const schools = await this.schoolsOf(viewer);
    const levels = this.levels(r, viewer, schools);
    if (!levels.view) throw notFound();
    return { r, levels, schools };
  }

  /**
   * Whose reach a saved report's rows and columns use for this viewer (owner 2026-12-03: "when I give someone the
   * info, they should see all of it"). Someone who has the report through a live grant (their own, their role's or,
   * a Teacher, their school's) sees it as the person who last saved it does: the creator, or the last editor, who
   * could see all of it when saving (every save is checked against the saver's role, so an editor never adds more than
   * they may see). Everyone else uses their own reach: a Super Administrator, an Administrator (unless the author is
   * the Super Administrator) or someone opening a report they saved last.
   */
  private async authorityFor(r: { createdById: string | null; updatedById: string | null; grants: GrantRow[] }, viewer: AuthUser, schools: ReadonlySet<string>): Promise<AuthUser> {
    if (isSuperAdmin(viewer)) return viewer;
    const granted = r.grants.some((g) => grantLive(g)
      && (g.userId === viewer.id || g.role === viewer.role || (!!g.schoolId && viewer.role === 'TEACHER' && schools.has(g.schoolId))));
    const authorId = r.updatedById ?? r.createdById;
    if (!granted || !authorId || authorId === viewer.id) return viewer;
    const a = await this.prisma.user.findUnique({ where: { id: authorId }, select: { id: true, username: true, role: true } });
    if (!a || (isAdmin(viewer) && !isSuperAdmin(a))) return viewer;
    return { id: a.id, username: a.username, role: a.role, divisionId: null, gradeLevel: null };
  }

  private assertDefinition(d: ReportDefinition, viewer: AuthUser) {
    const problems = definitionProblems(d, viewer.role);
    if (problems.length) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_REPORT', 'This report cannot be saved as it is. Check the chosen columns and filters, then save again.', { problems });
  }

  private definitionOf(r: { source: string; columns: unknown; filters: unknown; sort: unknown }): ReportDefinition {
    return { source: r.source, columns: r.columns as string[], filters: r.filters as ReportDefinition['filters'], sort: r.sort as ReportDefinition['sort'] };
  }

  private view(r: Prisma.CustomReportGetPayload<{ include: { grants: true; createdBy: typeof PERSON } }>, levels: Levels, templates: ReadonlySet<string>) {
    return {
      id: r.id, name: r.name, description: r.description, source: r.source, columns: r.columns, filters: r.filters, sort: r.sort,
      createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, myAccess: levels,
      // A template (owner 2026-11-25): every Administrator may start a report from it; only the Super Admin changes it.
      isTemplate: templates.has(r.id),
    };
  }

  /** The reports saved as templates (SystemSetting reports.templateIds; no table of their own). */
  private async templateIds(): Promise<Set<string>> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: TEMPLATES_KEY } });
    return new Set(Array.isArray(row?.value) ? (row.value as unknown[]).filter((x): x is string => typeof x === 'string') : []);
  }

  /** Marks or unmarks a report as a template (the Super Admin only), audited. */
  private async setTemplate(id: string, on: boolean, viewer: AuthUser, tx: Prisma.TransactionClient) {
    const row = await tx.systemSetting.findUnique({ where: { key: TEMPLATES_KEY } });
    const ids = new Set(Array.isArray(row?.value) ? (row.value as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    if (ids.has(id) === on) return;
    if (on) ids.add(id); else ids.delete(id);
    await tx.systemSetting.upsert({
      where: { key: TEMPLATES_KEY }, create: { key: TEMPLATES_KEY, value: [...ids], updatedById: viewer.id }, update: { value: [...ids], updatedById: viewer.id },
    });
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: on ? 'REPORT_TEMPLATE_SET' : 'REPORT_TEMPLATE_UNSET', entity: 'CustomReport', entityId: id, metadata: {} }, tx);
  }

  /** Only the Super Admin marks templates or changes one. */
  private assertTemplateRights(viewer: AuthUser, wantTemplate: boolean | undefined, isTemplateNow: boolean) {
    if (viewer.role === 'SUPER_ADMIN') return;
    if (wantTemplate === true || isTemplateNow) {
      throw new AppError(HttpStatus.FORBIDDEN, 'REPORT_TEMPLATE_SUPER_ADMIN_ONLY',
        isTemplateNow ? 'Only the Super Admin can change a template. Start a new report from it instead.' : 'Only the Super Admin can save a report as a template.');
    }
  }

  /**
   * The sources this viewer may build reports from (grouped), their fields (label, type, values, filterable, sortable,
   * protected — protected ones for the Super Admin only) and the filter conditions.
   */
  catalogue(viewer: AuthUser) {
    const superAdmin = viewer.role === 'SUPER_ADMIN';
    return {
      sources: Object.values(SOURCES)
        .filter((s) => (s.superAdminOnly ? superAdmin : s.scope === 'admin' ? isAdmin(viewer) : true))
        .map((s) => ({
          key: s.key, label: s.label, group: s.group, superAdminOnly: !!s.superAdminOnly,
          fields: s.fields.filter((f) => mayUseField(f, protectedAccess(viewer)))
            .map((f) => ({ key: f.key, label: f.label, type: f.type, values: visibleValues(f.values, viewer), filterable: !!f.where, sortable: !!f.orderBy, protected: !!f.protected })),
        })),
      operators: FILTER_OPS,
    };
  }

  /** The reports the viewer may open, with their levels on each. */
  async list(viewer: AuthUser) {
    const builder = this.builds(viewer);
    const schools = await this.schoolsOf(viewer);
    const rows = await this.prisma.customReport.findMany({
      where: {
        // Programme marks-report layouts (owner 2026-11-29) share the table but are never custom reports.
        deletedAt: null, source: { not: 'MARKS_TEMPLATE' },
        ...(!builder && { OR: [{ createdById: viewer.id }, { grants: { some: { OR: [
          { userId: viewer.id },
          // A role grant only for a known role (an unsupported role matches none).
          ...((APP_ROLES as readonly string[]).includes(viewer.role) ? [{ role: viewer.role as Role }] : []),
          ...(schools.size ? [{ schoolId: { in: [...schools] } }] : []),
        ] } } }] }),
      },
      include: { grants: true, createdBy: PERSON }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const templates = await this.templateIds();
    return rows.map((r) => ({ r, levels: this.levels(r, viewer, schools) })).filter((x) => x.levels.view).map((x) => this.view(x.r, x.levels, templates));
  }

  async get(id: string, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    return this.view(r, levels, await this.templateIds());
  }

  async create(dto: SaveReportDto, viewer: AuthUser) {
    const d = { source: dto.source, columns: dto.columns, filters: dto.filters ?? [], sort: dto.sort ?? [] };
    this.assertDefinition(d, viewer);
    this.assertTemplateRights(viewer, dto.isTemplate, false);
    const r = await this.prisma.$transaction(async (tx) => {
      const created = await tx.customReport.create({
        data: { name: dto.name, description: dto.description ?? null, ...d, filters: d.filters as never, sort: d.sort as never, createdById: viewer.id, updatedById: viewer.id },
      });
      await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_CREATED', entity: 'CustomReport', entityId: created.id, metadata: { name: dto.name, source: dto.source, columns: dto.columns } }, tx);
      if (dto.isTemplate) await this.setTemplate(created.id, true, viewer, tx);
      return created;
    });
    return this.get(r.id, viewer);
  }

  async update(id: string, dto: SaveReportDto, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (r.source === REGISTRATION_VIEW_SOURCE) throw editInRegistration();
    if (!levels.edit) throw forbidden('edit');
    const d = { source: dto.source, columns: dto.columns, filters: dto.filters ?? [], sort: dto.sort ?? [] };
    this.assertDefinition(d, viewer);
    this.assertTemplateRights(viewer, dto.isTemplate, (await this.templateIds()).has(id));
    await this.prisma.$transaction(async (tx) => {
      if (dto.isTemplate !== undefined) await this.setTemplate(id, dto.isTemplate, viewer, tx);
      await tx.customReport.update({
        where: { id }, data: { name: dto.name, description: dto.description ?? null, ...d, filters: d.filters as never, sort: d.sort as never, updatedById: viewer.id },
      });
      await this.audit.log({
        actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_UPDATED', entity: 'CustomReport', entityId: id,
        metadata: { from: { name: r.name, source: r.source, columns: r.columns }, to: { name: dto.name, source: dto.source, columns: dto.columns } },
      }, tx);
    });
    return this.get(id, viewer);
  }

  /** Kept for history (with its grants); it no longer appears or runs. The creator or a builder. */
  async remove(id: string, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (!levels.manage) throw forbidden('delete');
    this.assertTemplateRights(viewer, undefined, (await this.templateIds()).has(id));
    await this.prisma.$transaction(async (tx) => {
      await tx.customReport.update({ where: { id }, data: { deletedAt: new Date(), updatedById: viewer.id } });
      await this.setTemplate(id, false, viewer, tx);
      await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_DELETED', entity: 'CustomReport', entityId: id, metadata: { name: r.name } }, tx);
    });
    return { id, deleted: true };
  }

  /** The table of a source (its Prisma delegate). */
  private table(src: SourceDef): ReportTable {
    return (this.prisma as unknown as Record<string, ReportTable>)[src.model];
  }

  /** Column headers; a protected column that this viewer may not see says so. */
  private headers(d: ReportDefinition, viewer: AuthUser) {
    const src = SOURCES[d.source];
    const staff = this.seesFlags(viewer);
    return d.columns.map((c) => {
      const f = src.fields.find((x) => x.key === c)!;
      // type: so a screen can show values for people (dates in Kigali time, codes as words) as the documents do.
      const label = f.staffOnly && !staff ? `${f.label} (hidden: staff only)` : f.label;
      return { key: c, type: f.type, label: mayUseField(f, protectedAccess(viewer)) ? label : `${label} (hidden: personal data)` };
    });
  }

  /**
   * Suspected to Cheat / Coming to Camp (owner 2026-11-30): staff decisions, seen only by the staff who may record them —
   * Administrators, Head Coaches and Coaches (each within the source's scope); never a Teacher or anyone else.
   */
  private seesFlags(viewer: AuthUser): boolean {
    return isAdmin(viewer) || isHeadCoach(viewer) || isCoach(viewer);
  }

  /** Personal data shown (Administrators): recorded in the audit log, which report and which fields — never values. */
  private async auditPersonal(d: ReportDefinition, viewer: AuthUser, reportId: string | null, what: string, as: AuthUser = viewer) {
    const access = protectedAccess(as);
    if (!usesProtected(d, access)) return;
    const src = SOURCES[d.source];
    const fields = [...d.columns, ...d.filters.map((f) => f.field)].filter((k) => { const f = src.fields.find((x) => x.key === k); return !!f?.protected && mayUseField(f, access); });
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_PERSONAL_DATA_SHOWN', entity: 'CustomReport', entityId: reportId ?? undefined,
      metadata: { source: d.source, fields: [...new Set(fields)], what, ...(as.id !== viewer.id && { sharedBy: as.id }) } });
  }

  /** One page of rows for a definition, within the viewer's scope. */
  /** The viewer's scope, further limited to the granted schools when their access is through school grants only. */
  private async rowScope(viewer: AuthUser, src: SourceDef, onlySchools?: string[], reader: AuthUser = viewer): Promise<object> {
    let scope = await this.scopeFor(viewer, src);
    // A shared report read with its author's reach (authorityFor): Super Administrator accounts stay hidden from the reader.
    if (reader !== viewer && !seesSuperAdmins(reader)) {
      if (src.scope === 'people') scope = { AND: [scope, visibleUsersWhere(reader)] };
      else if (Object.hasOwn(PERSON_RELATION, src.key)) scope = { AND: [scope, { [PERSON_RELATION[src.key]]: visibleUsersWhere(reader) }] };
    }
    if (!onlySchools) return scope;
    const students = schoolStudentsWhere(onlySchools);
    if (src.scope === 'submissions') return { AND: [scope, { student: students }] };
    if (src.scope === 'people') return { AND: [scope, students] };
    return { AND: [scope, { [src.idField ?? 'id']: { in: [] } }] };
  }

  private async page(d: ReportDefinition, viewer: AuthUser, page: number, limit: number, reportId: string | null = null, onlySchools?: string[], as: AuthUser = viewer, search?: string) {
    const src = SOURCES[d.source];
    const base = definitionWhere(d, await this.rowScope(as, src, onlySchools, viewer));
    const found = searchWhere(d, search);
    const where = found ? { AND: [base, found] } : base;
    const t = this.table(src);
    const [rows, total] = await Promise.all([
      t.findMany({ where, select: src.select, orderBy: definitionOrder(d), skip: (page - 1) * limit, take: limit }),
      t.count({ where }),
    ]);
    await this.auditPersonal(d, viewer, reportId, 'view', as);
    return {
      columns: this.headers(d, as),
      rows: rows.map((r) => this.linked(cells(d, r, protectedAccess(as), this.seesFlags(as)), reportId)),
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Preview an unsaved definition (builders). */
  async preview(dto: Omit<SaveReportDto, 'name'>, viewer: AuthUser, page = 1, limit = 25) {
    const d = { source: dto.source, columns: dto.columns, filters: dto.filters ?? [], sort: dto.sort ?? [] };
    this.assertDefinition(d, viewer);
    return this.page(d, viewer, page, limit);
  }

  /** Preview a changed definition of an existing report (edit level). */
  async previewFor(id: string, dto: Omit<SaveReportDto, 'name'>, viewer: AuthUser, page = 1, limit = 25) {
    const { r, levels } = await this.load(id, viewer);
    if (r.source === REGISTRATION_VIEW_SOURCE) throw editInRegistration();
    if (!levels.edit) throw forbidden('edit');
    return this.preview(dto, viewer, page, limit);
  }

  /**
   * The rows a reader may see of a shared Registration data view: the view's own (the Super Administrator's reach), never
   * a Super Administrator account to anyone else, and only the granted schools' students for a school grant.
   */
  private registrationRestrict(viewer: AuthUser, levels: Levels): Prisma.UserWhereInput {
    const parts: Prisma.UserWhereInput[] = [];
    if (!seesSuperAdmins(viewer)) parts.push(visibleUsersWhere(viewer) as Prisma.UserWhereInput);
    if (levels.onlySchools) parts.push({ schoolId: { in: levels.onlySchools } });
    return { AND: parts };
  }

  private async registrationInput(r: { id: string; filters: unknown }) {
    const viewId = linkedViewId(r.filters);
    const v = viewId ? await this.registration.savedViewInput(viewId) : null;
    if (!v) throw new NotFoundException('This report is no longer available: its saved view was deleted in Registration data.');
    return v.input;
  }

  /** Personal data shown from a shared Registration data view: which report and which fields, never values. */
  private async auditRegistrationPersonal(r: { id: string; createdById: string | null }, viewer: AuthUser, personal: string[], what: string) {
    if (!personal.length) return;
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_PERSONAL_DATA_SHOWN', entity: 'CustomReport', entityId: r.id,
      metadata: { source: REGISTRATION_VIEW_SOURCE, fields: personal, what, ...(r.createdById && r.createdById !== viewer.id && { sharedBy: r.createdById }) } });
  }

  /** A saved report's cells: its camp-file links carry the report (owner 2026-12-26: those it is shared with open them). */
  private linked(row: Array<string | number | boolean | null>, reportId: string | null) {
    return reportId ? row.map((v) => withReport(v, reportId)) : row;
  }

  /**
   * A file of a December Camp report row (owner 2026-12-26: "all should be able to open the forms … the letters"): the
   * uploaded parental form or the invitation letter, for anyone who may view the report — only when the report shows
   * that column and the invitation is one of its rows (as they see them). Audited.
   */
  async campFile(reportId: string, invitationId: string, kind: string, viewer: AuthUser, res: Response) {
    const notHere = () => new AppError(HttpStatus.NOT_FOUND, 'NOT_IN_REPORT', 'This file is not part of this report. Open the report again and use its link.');
    if (kind !== 'parental-form' && kind !== 'letter') throw notHere();
    const { r, levels, schools } = await this.load(reportId, viewer);
    const d = this.definitionOf(r);
    if (d.source !== 'CAMP_INVITATIONS' || !d.columns.includes(CAMP_FILE_COLUMN[kind])) throw notHere();
    const src = SOURCES[d.source];
    const as = await this.authorityFor(r, viewer, schools);
    // The parental form is personal data: shown only where the report shows it (the Super Admin's report, or shared).
    if (kind === 'parental-form' && !isSuperAdmin(as)) throw notHere();
    const where = definitionWhere(d, await this.rowScope(as, src, levels.onlySchools, viewer));
    const extra = kind === 'letter' ? { status: 'PUBLISHED' as const } : { consentFileId: { not: null } };
    if (!(await this.prisma.campInvitation.count({ where: { AND: [where, { id: invitationId }, extra] } }))) throw notHere();
    if (kind === 'parental-form') return this.campPortal.reportConsent(viewer, invitationId, reportId, res);
    const { pdf, fileName } = await this.campInvitations.letterPdf(invitationId);
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'CAMP_LETTER_VIEWED', entity: 'CampInvitation', entityId: invitationId, metadata: { via: 'REPORT', reportId } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName.replace(/[^\w.-]/g, '-')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(Buffer.from(pdf));
  }

  /** Run a saved report (view level). */
  async run(id: string, viewer: AuthUser, page = 1, limit = 50, search?: string) {
    const { r, levels, schools } = await this.load(id, viewer);
    if (r.source === REGISTRATION_VIEW_SOURCE) {
      const p = await this.registration.reportPage(await this.registrationInput(r), this.registrationRestrict(viewer, levels), page, limit);
      await this.auditRegistrationPersonal(r, viewer, p.personal, 'view');
      await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_VIEWED', entity: 'CustomReport', entityId: id, metadata: { name: r.name, page, total: p.meta.total } });
      return { report: { id: r.id, name: r.name }, columns: p.columns, rows: p.rows, meta: p.meta };
    }
    const as = await this.authorityFor(r, viewer, schools);
    const result = await this.page(this.definitionOf(r), viewer, page, limit, r.id, levels.onlySchools, as, search);
    // The access log (owner 2026-11-28): every view, by whom, which page and how many rows they could see.
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_VIEWED', entity: 'CustomReport', entityId: id, metadata: { name: r.name, page, total: result.meta.total } });
    return { report: { id: r.id, name: r.name }, ...result };
  }

  /**
   * The students a saved report lists for this viewer (owner 2027-01-01: "invite the students by selecting their
   * report"): a people report (Students, All users…) read with the same reach as its rows, students only, at most
   * `max`. 400 REPORT_NOT_STUDENTS for a report of anything else.
   */
  async studentIdsOf(id: string, viewer: AuthUser, max = 5000): Promise<{ name: string; ids: string[] }> {
    const { r, levels, schools } = await this.load(id, viewer);
    const src = SOURCES[r.source];
    // Only the reports of students (Students) or of everyone (All users): never Teachers or Coaches.
    if (!src || src.model !== 'user' || !STUDENT_REPORT_SOURCES.includes(r.source)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'REPORT_NOT_STUDENTS', 'This report does not list students. Choose a Students report (or an All users report) to invite from.');
    }
    const as = await this.authorityFor(r, viewer, schools);
    const rows = await this.prisma.user.findMany({
      where: { AND: [definitionWhere(this.definitionOf(r), await this.rowScope(as, src, levels.onlySchools, viewer)), { role: 'STUDENT' }] },
      select: { id: true }, orderBy: { id: 'asc' }, take: max + 1,
    });
    if (rows.length > max) throw new AppError(HttpStatus.BAD_REQUEST, 'REPORT_TOO_LARGE', `This report lists more than ${max} students. Add a filter to the report, then try again.`);
    return { name: r.name, ids: rows.map((x) => x.id) };
  }

  /** Invite a saved report's students to a camp (draft invitations: nothing is sent until the camp is published). */
  async assignReportToCamp(id: string, campId: string, disciplineId: string | undefined, viewer: AuthUser) {
    const { name, ids } = await this.studentIdsOf(id, viewer);
    if (!ids.length) throw new AppError(HttpStatus.BAD_REQUEST, 'REPORT_HAS_NO_STUDENTS', 'This report lists no students today. Check its filters, then try again.');
    const result = await this.campInvitations.assign(campId, disciplineId, ids, viewer);
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_USED_FOR_CAMP', entity: 'CustomReport', entityId: id, metadata: { name, campId, listed: ids.length, assigned: result.assigned } });
    return { report: { id, name }, listed: ids.length, ...result };
  }

  /** The rows of a saved report for a document (capped; within the viewer's scope). */
  private async allRows(id: string, viewer: AuthUser, need: 'view' | 'download' = 'view') {
    const { r, levels, schools } = await this.load(id, viewer);
    // Checked before any row is read (a view-only user never makes the server read a whole export).
    if (need === 'download' && !levels.download) throw forbidden('download');
    const d = this.definitionOf(r);
    const src = SOURCES[d.source];
    const as = await this.authorityFor(r, viewer, schools);
    const where = definitionWhere(d, await this.rowScope(as, src, levels.onlySchools, viewer));
    const t = this.table(src);
    const total = await t.count({ where });
    if (total > EXPORT_MAX_ROWS) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'EXPORT_TOO_LARGE', `This report has ${total} rows; add filters to download at most ${EXPORT_MAX_ROWS}.`, { total, max: EXPORT_MAX_ROWS });
    }
    const raw = await t.findMany({ where, select: src.select, orderBy: definitionOrder(d) });
    return { r, levels, d, src, raw, as };
  }

  /** Counts by the source's summary fields (its rows as the viewer may see them). */
  private summarize(src: SourceDef, raw: unknown[]): SummaryGroup[] {
    return (src.summary ?? []).map((key) => {
      const f = src.fields.find((x) => x.key === key)!;
      const counts = new Map<string, number>();
      for (const row of raw) { const v = cellText(documentCell(f.type, f.value(row) as Cell)); counts.set(v, (counts.get(v) ?? 0) + 1); }
      return { key, label: f.label, counts: [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)) };
    });
  }

  /** The filters of a definition as people read them ("Subject is Mathematics"). */
  private filterTexts(d: ReportDefinition): string[] {
    const src = SOURCES[d.source];
    const OPS: Record<string, string> = { eq: 'is', neq: 'is not', in: 'is one of', contains: 'contains', gte: 'from', lte: 'until', isEmpty: 'is empty', isNotEmpty: 'is not empty' };
    return d.filters.map((f) => {
      const label = src.fields.find((x) => x.key === f.field)?.label ?? f.field;
      const v = Array.isArray(f.value) ? f.value.join(', ') : f.value === undefined || f.value === null ? '' : String(f.value);
      return `${label} ${OPS[f.op] ?? f.op}${v ? ` ${v}` : ''}`;
    });
  }

  /** Summary statistics of a saved report (view level): the row count and the counts by its source's summary fields. */
  async summary(id: string, viewer: AuthUser) {
    const loaded = await this.load(id, viewer);
    if (loaded.r.source === REGISTRATION_VIEW_SOURCE) {
      const p = await this.registration.reportPage(await this.registrationInput(loaded.r), this.registrationRestrict(viewer, loaded.levels), 1, 1);
      return { report: { id: loaded.r.id, name: loaded.r.name }, total: p.meta.total, groups: [] };
    }
    const { r, src, raw } = await this.allRows(id, viewer);
    return { report: { id: r.id, name: r.name }, total: raw.length, groups: this.summarize(src, raw) };
  }

  /** Download a saved report as CSV, Excel or PDF (download level), with ROF formatting. Capped at EXPORT_MAX_ROWS; audited. */
  async export(id: string, format: 'csv' | 'xlsx' | 'pdf', viewer: AuthUser, res: Response) {
    const loaded = await this.load(id, viewer);
    if (loaded.r.source === REGISTRATION_VIEW_SOURCE) return this.exportRegistrationView(loaded.r, loaded.levels, format, viewer, res);
    const { r, d, src, raw, as } = await this.allRows(id, viewer, 'download');
    const headers = this.headers(d, as).map((h) => h.label);
    const data = raw.map((x) => this.linked(cells(d, x, protectedAccess(as), this.seesFlags(as)), id));
    await this.auditPersonal(d, viewer, id, `export ${format}`, as);
    const base = `${r.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'report'}-${new Date().toISOString().slice(0, 10)}`;
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_EXPORTED', entity: 'CustomReport', entityId: id, metadata: { name: r.name, format, rows: data.length } });
    res.setHeader('Cache-Control', 'private, no-store');
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
      res.send(toCsv(headers, data.map((row) => row.map((v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v)))));
      return;
    }
    const me = await this.prisma.user.findUnique({ where: { id: viewer.id }, select: { firstName: true, lastName: true, username: true } });
    const document: ReportDocument = {
      title: r.name, description: r.description, source: src.label, filters: this.filterTexts(d),
      generatedBy: me ? `${me.firstName} ${me.lastName}`.trim() || me.username : viewer.username, generatedAt: new Date(),
      // Dates as dates (Kigali time), codes as words: the documents are read by people.
      headers, rows: data.map((row) => row.map((v, i) => documentCell(src.fields.find((f) => f.key === d.columns[i])?.type ?? 'text', v as Cell))),
      summary: this.summarize(src, raw),
    };
    if (format === 'pdf') {
      const buffer = await renderPdf(document);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
      res.send(buffer);
      return;
    }
    const buffer = await renderXlsx(document);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    res.send(buffer);
  }

  /** Download a shared Registration data view (download level): CSV and Excel streamed, PDF as the other reports. */
  private async exportRegistrationView(r: { id: string; name: string; description: string | null; filters: unknown; createdById: string | null }, levels: Levels, format: 'csv' | 'xlsx' | 'pdf', viewer: AuthUser, res: Response) {
    if (!levels.download) throw forbidden('download');
    const input = await this.registrationInput(r);
    const restrict = this.registrationRestrict(viewer, levels);
    const base = `${r.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'report'}-${new Date().toISOString().slice(0, 10)}`;
    await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_EXPORTED', entity: 'CustomReport', entityId: r.id, metadata: { name: r.name, format, source: REGISTRATION_VIEW_SOURCE } });
    if (format !== 'pdf') {
      // Registration data's own export: streamed, audited with the columns (personal ones named).
      await this.registration.export(input, format, viewer, res, restrict, base);
      return;
    }
    const all = await this.registration.reportRows(input, restrict, EXPORT_MAX_ROWS);
    await this.auditRegistrationPersonal(r, viewer, all.personal, 'export pdf');
    const me = await this.prisma.user.findUnique({ where: { id: viewer.id }, select: { firstName: true, lastName: true, username: true } });
    const buffer = await renderPdf({
      title: r.name, description: r.description, source: `Registration data · ${all.category}`, filters: [],
      generatedBy: me ? `${me.firstName} ${me.lastName}`.trim() || me.username : viewer.username, generatedAt: new Date(),
      headers: all.headers, rows: all.rows, summary: [],
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    res.send(buffer);
  }

  /**
   * The access log of a report (who may manage its access): every view, download and change of access, newest first
   * (from the audit log; at most 500).
   */
  async accessLog(id: string, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (!levels.manage) throw forbidden('see the access log of');
    const rows = await this.prisma.auditLog.findMany({
      where: { entity: 'CustomReport', entityId: id, action: { in: ['REPORT_VIEWED', 'REPORT_EXPORTED', 'REPORT_GRANTS_SET', 'REPORT_GRANT_REVOKED'] } },
      orderBy: { createdAt: 'desc' }, take: 500,
      select: { id: true, createdAt: true, action: true, actorRole: true, metadata: true, actor: { select: { id: true, firstName: true, lastName: true, username: true } } },
    });
    return { report: { id: r.id, name: r.name }, entries: rows.map((e) => {
      const m = (e.metadata ?? {}) as Record<string, unknown>;
      return { id: e.id, at: e.createdAt, action: e.action, actor: e.actor, actorRole: e.actorRole, format: m.format ?? null, rows: m.rows ?? m.total ?? null };
    }) };
  }

  /** Who has access, with their levels (the creator or a builder). */
  async grants(id: string, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (!levels.manage) throw forbidden('manage access to');
    const rows = await this.prisma.customReportGrant.findMany({
      where: { reportId: id }, orderBy: { createdAt: 'asc' },
      select: {
        id: true, role: true, canView: true, canDownload: true, canEdit: true, createdAt: true, updatedAt: true, expiresAt: true, revokedAt: true,
        user: { select: { id: true, firstName: true, lastName: true, username: true, role: true } }, school: { select: { id: true, name: true, code: true } },
      },
    });
    // A grant to a Super Administrator (account or role) is not shown to anyone else (Super Administrator privacy).
    const shown = rows.filter((g) => !isHiddenAccount(viewer, g.user) && !(g.role === HIDDEN_ROLE && !seesSuperAdmins(viewer)));
    const now = Date.now();
    return {
      report: { id: r.id, name: r.name, createdBy: r.createdBy, source: r.source },
      grants: shown.map((g) => ({ ...g, state: g.revokedAt ? 'REVOKED' : g.expiresAt && g.expiresAt.getTime() <= now ? 'EXPIRED' : 'ACTIVE' })),
    };
  }

  /**
   * Replace who has access (the creator or a builder): each grant names a user or a role and its levels; a grant with
   * no level is removed. Students and the STUDENT role are refused. Audited with what was added, changed and removed.
   */
  async setGrants(id: string, wanted: ReportGrantDto[], viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (!levels.manage) throw forbidden('manage access to');
    // Test submissions: shareable with Coaches too since 2026-11-29 (owner: blind marking off; coaches see names and schools).
    const now = Date.now();
    for (const g of wanted) {
      if ((g.userId ? 1 : 0) + (g.role ? 1 : 0) + (g.schoolId ? 1 : 0) !== 1) throw new AppError(HttpStatus.BAD_REQUEST, 'INVALID_GRANTEE', 'Each grant names exactly one user, one role or one school.');
      if (g.role === 'STUDENT') throw new AppError(HttpStatus.BAD_REQUEST, 'GRANTEE_NOT_ALLOWED', 'Reports are never shared with students.');
      if (g.expiresAt && new Date(g.expiresAt).getTime() <= now) throw new AppError(HttpStatus.BAD_REQUEST, 'EXPIRY_IN_PAST', 'The expiry date has already passed. Choose a later date, or no expiry.');
    }
    const schoolIds = wanted.flatMap((g) => (g.schoolId ? [g.schoolId] : []));
    const schools = schoolIds.length ? await this.prisma.school.findMany({ where: { id: { in: schoolIds } }, select: { id: true } }) : [];
    for (const sid of schoolIds) if (!schools.some((x) => x.id === sid)) throw new AppError(HttpStatus.BAD_REQUEST, 'UNKNOWN_GRANTEE', 'A chosen school does not exist.', { schoolId: sid });
    const userIds = wanted.flatMap((g) => (g.userId ? [g.userId] : []));
    // A Super Administrator is, for anyone else, a user that does not exist (UNKNOWN_GRANTEE).
    const users = await this.prisma.user.findMany({ where: { AND: [{ id: { in: userIds } }, visibleUsersWhere(viewer)] }, select: { id: true, role: true } });

    for (const id2 of userIds) {
      const u = users.find((x) => x.id === id2);
      if (!u) throw new AppError(HttpStatus.BAD_REQUEST, 'UNKNOWN_GRANTEE', 'A chosen user does not exist.', { userId: id2 });
      if (u.role === 'STUDENT') throw new AppError(HttpStatus.BAD_REQUEST, 'GRANTEE_NOT_ALLOWED', 'Reports are never shared with students.', { userId: id2 });
    }
    const keyOf = (g: { userId?: string | null; role?: string | null; schoolId?: string | null }) =>
      (g.userId ? `user:${g.userId}` : g.schoolId ? `school:${g.schoolId}` : `role:${g.role}`);
    // A shared Registration data view is changed in Registration data only: its grants never carry "edit".
    const editable = r.source !== REGISTRATION_VIEW_SOURCE;
    const next = new Map(wanted.map((g) => (editable ? g : { ...g, canEdit: false })).filter((g) => g.canView || g.canDownload || g.canEdit).map((g) => [keyOf(g), g]));
    const sent: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      const fresh: Array<{ userId?: string | null; role?: string | null; schoolId?: string | null; access: ReportSharedPayload['access'] }> = [];
      const current = await tx.customReportGrant.findMany({ where: { reportId: id }, include: { user: { select: { role: true } } } });
      // Grants the viewer cannot see (a Super Administrator's) are kept as they are.
      // Removed = revoked (owner 2026-11-28): kept for the history, gives nothing.
      // An expired grant is left as it is (it ran out; it cannot be sent again with its past date): its history says expired.
      const removed = current.filter((c) => !c.revokedAt && !(c.expiresAt && c.expiresAt.getTime() <= now) && !next.has(c.grantee)
        && !isHiddenAccount(viewer, c.user) && !(c.role === HIDDEN_ROLE && !seesSuperAdmins(viewer)));
      if (removed.length) await tx.customReportGrant.updateMany({ where: { id: { in: removed.map((c) => c.id) } }, data: { revokedAt: new Date(), revokedById: viewer.id } });
      const changes: Array<Record<string, unknown>> = [];
      for (const [grantee, g] of next) {
        const expiresAt = g.expiresAt ? new Date(g.expiresAt) : null;
        const data = { canView: !!(g.canView || g.canDownload || g.canEdit), canDownload: !!g.canDownload, canEdit: !!g.canEdit, expiresAt };
        const before = current.find((c) => c.grantee === grantee);
        if (before && !before.revokedAt && before.canView === data.canView && before.canDownload === data.canDownload && before.canEdit === data.canEdit
          && (before.expiresAt?.getTime() ?? null) === (expiresAt?.getTime() ?? null)) continue;
        await tx.customReportGrant.upsert({
          where: { reportId_grantee: { reportId: id, grantee } },
          create: { reportId: id, grantee, userId: g.userId ?? null, role: (g.role as Role) ?? null, schoolId: g.schoolId ?? null, ...data, grantedById: viewer.id },
          // Granting again after a revocation restores it (grantedById and updatedAt record the new grant).
          update: { ...data, revokedAt: null, revokedById: null, grantedById: viewer.id },
        });
        // Newly given access (or given it again after a revocation or expiry): told by e-mail (owner 2027-01-01).
        if (!before || before.revokedAt || (before.expiresAt && before.expiresAt.getTime() <= now)) {
          fresh.push({ userId: g.userId, role: g.role, schoolId: g.schoolId, access: data.canEdit ? 'EDIT' : data.canDownload ? 'DOWNLOAD' : 'VIEW' });
        }
        changes.push({ grantee, ...data, before: before ? { canView: before.canView, canDownload: before.canDownload, canEdit: before.canEdit, expiresAt: before.expiresAt, revoked: !!before.revokedAt } : null });
      }
      if (changes.length || removed.length) {
        await this.audit.log({
          actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_GRANTS_SET', entity: 'CustomReport', entityId: id,
          metadata: { name: r.name, changed: changes, revoked: removed.map((c) => c.grantee) },
        }, tx);
      }
      if (fresh.length) sent.push(...await this.notifyShared(tx, { id: r.id, name: r.name }, fresh, viewer));
    });
    this.notices.dispatchAfterCommit(sent);
    return this.grants(id, viewer);
  }
  /**
   * "A report was shared with you" (owner 2027-01-01): every active, activated person behind the new grants — the named
   * user, everyone with the role, the school's teachers — once, never the one who shared it, never a student. Super
   * Administrator accounts are reached only when the sharer may see them.
   */
  private async notifyShared(
    tx: Prisma.TransactionClient, report: { id: string; name: string },
    fresh: ReadonlyArray<{ userId?: string | null; role?: string | null; schoolId?: string | null; access: ReportSharedPayload['access'] }>, viewer: AuthUser,
  ): Promise<string[]> {
    const order = { VIEW: 0, DOWNLOAD: 1, EDIT: 2 } as const;
    const people = new Map<string, { id: string; email: string; firstName: string; role: string; activatedAt: Date | null; access: ReportSharedPayload['access'] }>();
    for (const g of fresh) {
      const who: Prisma.UserWhereInput = g.userId ? { id: g.userId }
        : g.role ? { role: g.role as Role }
        : { teacherSchools: { some: { schoolId: g.schoolId!, isActive: true } } };
      const rows = await tx.user.findMany({
        where: { AND: [who, visibleUsersWhere(viewer), { accountStatus: 'ACTIVE', isActive: true, role: { not: 'STUDENT' }, id: { not: viewer.id } }] },
        select: { id: true, email: true, firstName: true, role: true, activatedAt: true },
      });
      for (const u of rows) {
        const had = people.get(u.id);
        if (!had || order[g.access] > order[had.access]) people.set(u.id, { ...u, access: g.access });
      }
    }
    if (!people.size) return [];
    const sharer = await tx.user.findUnique({ where: { id: viewer.id }, select: { firstName: true, lastName: true, role: true } });
    // A Super Administrator appears as "ROF Administration" to everyone else (Super Administrator privacy).
    const sharedBy = !sharer ? 'ROF Administration' : sharer.role === 'SUPER_ADMIN' ? 'ROF Administration' : `${sharer.firstName} ${sharer.lastName}`.trim();
    const stamp = Date.now();
    return this.notices.enqueueMany(tx, [...people.values()].map((u) => ({
      type: DecisionEvents.ReportShared, dedupeKey: `${DecisionEvents.ReportShared}:${report.id}:${u.id}:${stamp}`,
      recipient: { userId: u.id, email: u.email, firstName: u.firstName },
      entity: { type: 'CustomReport', id: report.id },
      payload: { activated: u.activatedAt !== null, reportId: report.id, reportName: report.name, sharedBy, access: u.access, path: reportPathFor(u.role, report.id) },
    })));
  }

  /** Revoke one grant now (who may manage access): kept for the history, gives nothing from now on. Audited. */
  async revokeGrant(id: string, grantId: string, viewer: AuthUser) {
    const { r, levels } = await this.load(id, viewer);
    if (!levels.manage) throw forbidden('manage access to');
    const g = await this.prisma.customReportGrant.findFirst({ where: { id: grantId, reportId: id }, include: { user: { select: { id: true, role: true } } } });
    if (!g || isHiddenAccount(viewer, g.user) || (g.role === HIDDEN_ROLE && !seesSuperAdmins(viewer))) {
      throw new AppError(HttpStatus.NOT_FOUND, 'GRANT_NOT_FOUND', 'That access was not found. Reload the page.');
    }
    if (!g.revokedAt) {
      await this.prisma.$transaction(async (tx) => {
        await tx.customReportGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedById: viewer.id } });
        await this.audit.log({ actorId: viewer.id, actorRole: viewer.role, action: 'REPORT_GRANT_REVOKED', entity: 'CustomReport', entityId: id, metadata: { name: r.name, grantee: g.grantee } }, tx);
      });
    }
    return this.grants(id, viewer);
  }
}
