/**
 * Route handlers added AFTER the P1-02 guard-decision baseline was captured
 * (route-access-baseline.json, which is never re-captured or edited).
 *
 * Each new handler is listed here with the decision it must give for every
 * baseline caller. The P1-02 regression test checks baseline handlers against
 * the baseline and these handlers against this list, so a new route can never
 * slip in undeclared or with unreviewed access. Test-only (excluded from the build).
 */
type Decision = 'allow' | '401' | '403';
export interface AddedRouteDecisions { anonymous: Decision; STUDENT: Decision; MENTOR: Decision; ADMIN: Decision; UNKNOWN_ROLE: Decision }

const SUPER_ADMIN_ONLY: AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: '403', ADMIN: '403', UNKNOWN_ROLE: '403' };
const ADMINISTRATORS:   AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: '403', ADMIN: 'allow', UNKNOWN_ROLE: '403' };
/** courses.view: every known role that views courses; an unknown role holds nothing. */
/** @Roles('STUDENT'): students only. */
const STUDENTS_ONLY: AddedRouteDecisions = { anonymous: '401', STUDENT: 'allow', MENTOR: '403', ADMIN: '403', UNKNOWN_ROLE: '403' };
/** @Roles('TEACHER'): of the baseline callers (none is a Teacher), nobody. */
const TEACHERS_ONLY: AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: '403', ADMIN: '403', UNKNOWN_ROLE: '403' };
/** @Public: everyone, signed in or not. */
const PUBLIC: AddedRouteDecisions = { anonymous: 'allow', STUDENT: 'allow', MENTOR: 'allow', ADMIN: 'allow', UNKNOWN_ROLE: 'allow' };
/** Granted only by an individual delegation (P1-11): no baseline caller holds it. */
const NOBODY_BY_DEFAULT: AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: '403', ADMIN: '403', UNKNOWN_ROLE: '403' };
const COURSE_VIEWERS:   AddedRouteDecisions = { anonymous: '401', STUDENT: 'allow', MENTOR: 'allow', ADMIN: 'allow', UNKNOWN_ROLE: '403' };
/** tests.mark (Test Management Phase 3): Coaches only — Administrators never mark (ADMIN_PROHIBITED, G4). */
const COACHES_ONLY:     AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: 'allow', ADMIN: '403', UNKNOWN_ROLE: '403' };
/** students.classifyLevel (Olympiad levels, owner 2026-11-21): User Managers and Coaches (the service limits a Coach to their programmes' students). */
const ADMINS_AND_COACHES: AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: 'allow', ADMIN: 'allow', UNKNOWN_ROLE: '403' };
/** @Authenticated: every signed-in caller, whatever the role (own data only, or data shown to every member). */
const SIGNED_IN:        AddedRouteDecisions = { anonymous: '401', STUDENT: 'allow', MENTOR: 'allow', ADMIN: 'allow', UNKNOWN_ROLE: 'allow' };
/** @Roles('TEACHER', 'MENTOR', 'HEAD_COACH') (banking information): of the baseline callers, coaches only. */
/** competitions.resources.view (2026-12-08): every known role; an unknown role holds nothing. */
const EVERY_ROLE:       AddedRouteDecisions = { anonymous: '401', STUDENT: 'allow', MENTOR: 'allow', ADMIN: 'allow', UNKNOWN_ROLE: '403' };
const BANKING_ROLES_ONLY: AddedRouteDecisions = { anonymous: '401', STUDENT: '403', MENTOR: 'allow', ADMIN: '403', UNKNOWN_ROLE: '403' };

export const ADDED_SINCE_BASELINE: Readonly<Record<string, AddedRouteDecisions>> = {
  // P1-09 — individual permission overrides (permissions.manageOverrides: Super Admin only)
  'GET /api/v1/admin/users/:id/permission-overrides  PermissionOverridesController.list':                    SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/users/:id/permission-overrides  PermissionOverridesController.create':                 SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/users/:id/permission-overrides/:overrideId  PermissionOverridesController.revoke':    SUPER_ADMIN_ONLY,
  // P1-09 — reading effective permissions and the catalogue (permissions.view: ADMIN and SUPER_ADMIN)
  'GET /api/v1/admin/users/:id/permissions  PermissionOverridesController.effective':                       ADMINISTRATORS,
  'GET /api/v1/admin/permissions/catalogue  PermissionOverridesController.catalogue':                       ADMINISTRATORS,
  // P1-10 — programmes (read-only list: courses.view), heads (programmes.manageHeads) and members
  // (programmes.manageMembers; Head Coaches too, in programmes they head — HEAD_COACH is not a baseline caller)
  'GET /api/v1/programmes  ProgrammesController.list':                                                       COURSE_VIEWERS,
  'GET /api/v1/admin/programmes/:id/heads  AdminProgrammesController.heads':                                  ADMINISTRATORS,
  'PUT /api/v1/admin/programmes/:id/heads  AdminProgrammesController.setHeads':                               ADMINISTRATORS,
  'GET /api/v1/admin/programmes/:id/members  AdminProgrammesController.members':                              ADMINISTRATORS,
  'POST /api/v1/admin/programmes/:id/members  AdminProgrammesController.addMember':                           ADMINISTRATORS,
  'DELETE /api/v1/admin/programmes/:id/members/:userId  AdminProgrammesController.endMember':                ADMINISTRATORS,
  // 2026-11-14 — students who can be added to a programme (programmes.manageMembers; Head Coaches too, own
  // programmes only and only students in no programme — HEAD_COACH is not a baseline caller)
  'GET /api/v1/admin/programmes/:id/student-candidates  AdminProgrammesController.studentCandidates':        ADMINISTRATORS,
  // P1-10 part 3 — coach invitation into a programme (users.manageCoaches; Head Coaches too, pending approval)
  'POST /api/v1/admin/programmes/:id/coach-invitations  AdminProgrammesController.inviteCoach':              ADMINISTRATORS,
  // P1-11 — teacher school assignments and delegations (users.manageTeachers)
  'GET /api/v1/admin/teacher-assignments  TeacherSchoolsController.list':                                     ADMINISTRATORS,
  'POST /api/v1/admin/teacher-assignments  TeacherSchoolsController.assign':                                  ADMINISTRATORS,
  'DELETE /api/v1/admin/teacher-assignments/:id  TeacherSchoolsController.end':                               ADMINISTRATORS,
  'GET /api/v1/admin/teachers/:id/delegations  TeacherDelegationsController.list':                            ADMINISTRATORS,
  'POST /api/v1/admin/teachers/:id/delegations  TeacherDelegationsController.grant':                          ADMINISTRATORS,
  'DELETE /api/v1/admin/teachers/:id/delegations/:overrideId  TeacherDelegationsController.revoke':           ADMINISTRATORS,
  // P1-11 — the teacher's school-scoped views. students.viewScoped: ADMIN holds it (guard allows; the
  // service serves Teachers only → 403 ROLE_NOT_SUPPORTED). The other three: delegation only.
  'GET /api/v1/teacher/students  TeacherStudentsController.list':                                             ADMINISTRATORS,
  'GET /api/v1/teacher/students/:id  TeacherStudentsController.profile':                                      NOBODY_BY_DEFAULT,
  // P1-11 — the official directory's Province → District → Sector tree for the Rwanda sign-up form
  'GET /api/v1/schools/locations  SchoolsController.locations':                                               PUBLIC,
  // School administration PR A — student–school verification (schools.manage: Administrators, Super Admins)
  'GET /api/v1/admin/school-affiliations  AdminSchoolAffiliationsController.list':                            ADMINISTRATORS,
  'GET /api/v1/admin/school-affiliations/:id  AdminSchoolAffiliationsController.get':                         ADMINISTRATORS,
  'POST /api/v1/admin/school-affiliations/:id/verify  AdminSchoolAffiliationsController.verify':              ADMINISTRATORS,
  'POST /api/v1/admin/school-affiliations/:id/reject  AdminSchoolAffiliationsController.reject':              ADMINISTRATORS,
  'POST /api/v1/admin/school-affiliations/:id/revoke  AdminSchoolAffiliationsController.revoke':              ADMINISTRATORS,
  'GET /api/v1/admin/users/:id/school-affiliations  AdminSchoolAffiliationsController.history':               ADMINISTRATORS,
  'GET /api/v1/me/school-affiliation  MySchoolAffiliationController.mine':                                    STUDENTS_ONLY,
  // School administration PR B — school records (schools.manage: Administrators, Super Admins)
  'GET /api/v1/admin/schools  AdminSchoolsController.list':                                                   ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id  AdminSchoolsController.get':                                                ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/students  AdminSchoolsController.students':                                  ADMINISTRATORS,
  'POST /api/v1/admin/schools  AdminSchoolsController.create':                                                ADMINISTRATORS,
  'PATCH /api/v1/admin/schools/:id  AdminSchoolsController.update':                                           ADMINISTRATORS,
  'PATCH /api/v1/admin/schools/:id/active  AdminSchoolsController.setActive':                                 ADMINISTRATORS,
  // School administration PR C — claim resolution (schools.manage) and the student's own claim (STUDENT)
  'POST /api/v1/admin/school-affiliations/:id/match  AdminSchoolAffiliationsController.match':                ADMINISTRATORS,
  'POST /api/v1/admin/school-affiliations/:id/reopen  AdminSchoolAffiliationsController.reopen':              ADMINISTRATORS,
  'GET /api/v1/admin/school-affiliations/:id/candidates  AdminSchoolAffiliationsController.candidates':       ADMINISTRATORS,
  'POST /api/v1/me/school-affiliation  MySchoolAffiliationController.request':                                STUDENTS_ONLY,
  // School administration PR D — bulk school import (schools.manage)
  'GET /api/v1/admin/schools/import-template  AdminSchoolsController.importTemplate':                         ADMINISTRATORS,
  'POST /api/v1/admin/schools/import  AdminSchoolsController.import':                                         ADMINISTRATORS,
  // School directory S1 — contacts, offerings, history and reference data (schools.manage)
  'GET /api/v1/admin/schools/reference-data  AdminSchoolsController.referenceData':                           ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/contacts  AdminSchoolsController.contacts':                                  ADMINISTRATORS,
  'PUT /api/v1/admin/schools/:id/contacts  AdminSchoolsController.putContacts':                               ADMINISTRATORS,
  'POST /api/v1/admin/schools/:id/contacts/:contactId/verify  AdminSchoolsController.verifyContact':          ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/offerings  AdminSchoolsController.offerings':                                ADMINISTRATORS,
  'PUT /api/v1/admin/schools/:id/offerings  AdminSchoolsController.putOfferings':                             ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/history  AdminSchoolsController.history':                                    ADMINISTRATORS,
  // School directory S2a — directory sync dry runs and reports (schools.manage)
  'POST /api/v1/admin/school-sync/runs  SchoolSyncController.create':                                         ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs  SchoolSyncController.list':                                            ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs/:id  SchoolSyncController.get':                                         ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs/:id/items  SchoolSyncController.items':                                 ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs/:id/changes  SchoolSyncController.changes':                             ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs/:id/report.csv  SchoolSyncController.report':                           ADMINISTRATORS,
  // School directory S2b — review (schools.manage) and approve / apply / resolve (schools.syncDirectory: Super Admins only)
  'GET /api/v1/admin/school-sync/runs/:id/review  SchoolSyncReviewController.summary':                         ADMINISTRATORS,
  'GET /api/v1/admin/school-sync/runs/:id/categories  SchoolSyncReviewController.categories':                  ADMINISTRATORS,
  'POST /api/v1/admin/school-sync/runs/:id/decisions  SchoolSyncReviewController.decide':                      ADMINISTRATORS,
  'POST /api/v1/admin/school-sync/runs/:id/items/:itemId/proposal  SchoolSyncReviewController.propose':        ADMINISTRATORS,
  'POST /api/v1/admin/school-sync/runs/:id/recompare  SchoolSyncReviewController.recompare':                   ADMINISTRATORS,
  'POST /api/v1/admin/school-sync/runs/:id/approve  SchoolSyncReviewController.approve':                       SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/school-sync/runs/:id/apply  SchoolSyncReviewController.apply':                           SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/school-sync/runs/:id/items/:itemId/resolve  SchoolSyncReviewController.resolve':         SUPER_ADMIN_ONLY,
  // E-mail deliveries across transactional and bulk e-mail (email.bulkSend, as the existing e-mail job routes)
  'GET /api/v1/admin/email/deliveries  EmailController.listAllDeliveries':                                    ADMINISTRATORS,
  'POST /api/v1/admin/email/deliveries/:id/retry  EmailController.retryDelivery':                             ADMINISTRATORS,
  // Documents on an administrator's e-mail (owner 2026-12-23).
  'POST /api/v1/admin/email/attachments  EmailController.uploadAttachment':                                   ADMINISTRATORS,
  // Teacher self-registration (owner-approved): public application, Administrator review (users.manageTeachers)
  'GET /api/v1/auth/register/teacher/availability  TeacherRegistrationController.availability':                PUBLIC,
  'POST /api/v1/auth/register/teacher  TeacherRegistrationController.register':                               PUBLIC,
  'GET /api/v1/admin/teacher-applications  AdminTeacherApplicationsController.list':                          ADMINISTRATORS,
  'GET /api/v1/admin/teacher-applications/:id  AdminTeacherApplicationsController.get':                       ADMINISTRATORS,
  'POST /api/v1/admin/teacher-applications/:id/approve  AdminTeacherApplicationsController.approve':          ADMINISTRATORS,
  'POST /api/v1/admin/teacher-applications/:id/reject  AdminTeacherApplicationsController.reject':            ADMINISTRATORS,
  // Decision notifications (owner-approved): school verification of a missing-school application
  // (users.manageTeachers) and the delivery log (email.bulkSend: Administrators, Super Admins)
  'POST /api/v1/admin/teacher-applications/:id/school  AdminTeacherApplicationsController.verifySchool':      ADMINISTRATORS,
  'GET /api/v1/admin/notification-deliveries  DecisionNotificationsController.list':                          ADMINISTRATORS,
  'POST /api/v1/admin/notification-deliveries/:id/retry  DecisionNotificationsController.retry':              ADMINISTRATORS,
  // Owner decision 2026-11-14: an administrator verifies a school (schools.manage, like every school edit).
  'POST /api/v1/admin/schools/:id/verify  AdminSchoolsController.verify':                                     ADMINISTRATORS,
  // Profile pictures (2026-11-15): own picture (any signed-in user), viewing (any signed-in user, never anonymous),
  // another account's picture (users.manage + the role policy on the target account, in AvatarService)
  'PUT /api/v1/me/avatar  MeController.setAvatar':                                                             SIGNED_IN,
  'DELETE /api/v1/me/avatar  MeController.removeAvatar':                                                       SIGNED_IN,
  // Owner decision 9.3 (2026-11-18): a student without a date of birth gives it at first sign-in
  'PUT /api/v1/me/date-of-birth  MeController.setDateOfBirth':                                                  STUDENTS_ONLY,
  // Owner 2026-11-20: a user without a gender gives it once (any signed-in user; asked of students, teachers, coaches)
  'PUT /api/v1/me/gender  MeController.setGender':                                                              SIGNED_IN,
  // Session inactivity (owner 2026-11-28): the browser reports user activity for its own session.
  'POST /api/v1/auth/activity  AuthController.activity':                                                         SIGNED_IN,
  // Student public profiles (owner 2026-11-29): students (their own profile, search, corrections), any signed-in caller
  // for a profile (StudentOverviewService.mayView decides, 404 otherwise), users.manage for official records.
  'GET /api/v1/students/search  StudentProfilesController.search':                                                 STUDENTS_ONLY,
  'GET /api/v1/students/:id/profile  StudentProfilesController.profile':                                           SIGNED_IN,
  'GET /api/v1/me/profile  StudentProfilesController.mine':                                                        STUDENTS_ONLY,
  'PUT /api/v1/me/profile  StudentProfilesController.update':                                                      STUDENTS_ONLY,
  'GET /api/v1/me/profile/preview  StudentProfilesController.preview':                                             STUDENTS_ONLY,
  'POST /api/v1/me/profile/corrections  StudentProfilesController.requestCorrection':                              STUDENTS_ONLY,
  'GET /api/v1/me/profile/corrections  StudentProfilesController.myCorrections':                                   STUDENTS_ONLY,
  'GET /api/v1/admin/students/:id/profile  AdminStudentProfilesController.view':                                   ADMINISTRATORS,
  'POST /api/v1/admin/students/:id/achievements  AdminStudentProfilesController.createAchievement':                ADMINISTRATORS,
  'PUT /api/v1/admin/achievements/:id  AdminStudentProfilesController.updateAchievement':                          ADMINISTRATORS,
  'POST /api/v1/admin/achievements/:id/publish  AdminStudentProfilesController.publish':                           ADMINISTRATORS,
  'POST /api/v1/admin/achievements/:id/withdraw  AdminStudentProfilesController.withdraw':                         ADMINISTRATORS,
  'GET /api/v1/admin/profile-corrections  AdminStudentProfilesController.corrections':                             ADMINISTRATORS,
  'POST /api/v1/admin/profile-corrections/:id/review  AdminStudentProfilesController.review':                      ADMINISTRATORS,
  'POST /api/v1/admin/students/:id/profile/moderate  AdminStudentProfilesController.moderate':                     ADMINISTRATORS,
  'GET /api/v1/users/:id/avatar  UserAvatarController.avatar':                                                 SIGNED_IN,
  'PUT /api/v1/admin/users/:id/avatar  UsersController.setAvatar':                                             ADMINISTRATORS,
  'DELETE /api/v1/admin/users/:id/avatar  UsersController.removeAvatar':                                       ADMINISTRATORS,
  // Account states (2026-11-16): users.manage + the transition's permission and the role policy (AccountStatusService);
  // the history needs users.viewStatusHistory
  'POST /api/v1/admin/users/:id/status-changes  UsersController.changeStatus':                                 ADMINISTRATORS,
  'GET /api/v1/admin/users/:id/status-history  UsersController.statusHistory':                                 ADMINISTRATORS,
  // Bulk user operations (2026-11-17): users.bulkManage (export: users.export); each action's own permission and the
  // per-account role policy are checked in BulkOperationsService / BulkOperationsWorker
  'POST /api/v1/admin/users/bulk/preview  BulkOperationsController.preview':                                   ADMINISTRATORS,
  'POST /api/v1/admin/users/bulk  BulkOperationsController.execute':                                           ADMINISTRATORS,
  'GET /api/v1/admin/users/bulk  BulkOperationsController.list':                                               ADMINISTRATORS,
  'POST /api/v1/admin/users/bulk/export  BulkOperationsController.export':                                     ADMINISTRATORS,
  'GET /api/v1/admin/users/bulk/:id  BulkOperationsController.get':                                            ADMINISTRATORS,
  'GET /api/v1/admin/users/bulk/:id/items  BulkOperationsController.items':                                    ADMINISTRATORS,
  'POST /api/v1/admin/users/bulk/:id/cancel  BulkOperationsController.cancel':                                 ADMINISTRATORS,
  // Form availability (2026-11-15): the public view of every form (no sign-in), and the administrators' management
  // (forms.view, forms.manageAvailability, forms.editMessages: Administrators and Super Admins)
  'GET /api/v1/forms  FormsController.list':                                                                  PUBLIC,
  'GET /api/v1/forms/:key  FormsController.one':                                                              PUBLIC,
  'GET /api/v1/admin/forms  AdminFormsController.list':                                                       ADMINISTRATORS,
  'GET /api/v1/admin/forms/:key  AdminFormsController.one':                                                   ADMINISTRATORS,
  'GET /api/v1/admin/forms/:key/history  AdminFormsController.history':                                       ADMINISTRATORS,
  'PATCH /api/v1/admin/forms/:key/availability  AdminFormsController.availability':                           ADMINISTRATORS,
  'PATCH /api/v1/admin/forms/:key/messages  AdminFormsController.messages':                                   ADMINISTRATORS,
  // Request more information on applications (2026-11-17, ADR-009): Administrators ask (users.manageTeachers,
  // mentorRequests.decide); the applicant (no account) answers through the one-time link.
  'POST /api/v1/admin/teacher-applications/:id/request-info  AdminTeacherApplicationsController.requestInfo':  ADMINISTRATORS,
  'POST /api/v1/mentor-requests/:id/request-info  MentorRequestsController.requestInfo':                      ADMINISTRATORS,
  // Final review 2026-11-18 (owner approvals): date-of-birth corrections (users.manage) and application picture review
  'PUT /api/v1/admin/users/:id/date-of-birth  UsersController.correctDateOfBirth':                              ADMINISTRATORS,
  'GET /api/v1/admin/users/:id/date-of-birth-history  UsersController.dateOfBirthHistory':                      ADMINISTRATORS,
  'GET /api/v1/admin/teacher-applications/:id/avatar  AdminTeacherApplicationsController.avatar':              ADMINISTRATORS,
  'GET /api/v1/mentor-requests/:id/avatar  MentorRequestsController.avatar':                                    ADMINISTRATORS,
  'POST /api/v1/applications/info-requests/view  ApplicationInfoRequestsController.view':                    PUBLIC,
  'POST /api/v1/applications/info-requests/answer  ApplicationInfoRequestsController.answer':                 PUBLIC,
  // Optional profile picture right after registering (REG-02): the one-time token is the authorization.
  'PUT /api/v1/auth/register/avatar  RegistrationAvatarController.upload':                                   PUBLIC,
  // Registration timeline (REG-13): users.manage, as the user page.
  'GET /api/v1/admin/users/:id/registration-timeline  UsersController.registrationTimeline':                ADMINISTRATORS,
  // Teacher–student access (TS-1…TS-6): users.manageTeachers (Administrators); the teacher's counts: students.viewScoped
  // (ADMIN holds it — the service then answers 403 ROLE_NOT_SUPPORTED, as for the teacher's list).
  'GET /api/v1/admin/teacher-students  TeacherStudentAssignmentsController.list':                             ADMINISTRATORS,
  'POST /api/v1/admin/teacher-students  TeacherStudentAssignmentsController.assign':                          ADMINISTRATORS,
  'POST /api/v1/admin/teacher-students/reassign  TeacherStudentAssignmentsController.reassign':               ADMINISTRATORS,
  'DELETE /api/v1/admin/teacher-students/:id  TeacherStudentAssignmentsController.end':                       ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/access  SchoolAccessController.access':                                     ADMINISTRATORS,
  'GET /api/v1/admin/schools/:id/access/students  SchoolAccessController.students':                          ADMINISTRATORS,
  'POST /api/v1/admin/teachers/:id/delegations/:overrideId/students  TeacherDelegationsController.addStudents': ADMINISTRATORS,
  'DELETE /api/v1/admin/teachers/:id/delegations/:overrideId/students/:studentId  TeacherDelegationsController.removeStudent': ADMINISTRATORS,
  'POST /api/v1/admin/teachers/:id/delegations/:overrideId/reviewed  TeacherDelegationsController.reviewed':  ADMINISTRATORS,
  'GET /api/v1/teacher/students/summary  TeacherStudentsController.summary':                                  ADMINISTRATORS,
  // Countries (owner decision 2026-11-19): the public list (no sign-in; the registration forms read it) and its
  // administration (reference.manage: Administrators and Super Admins).
  'GET /api/v1/countries  CountriesController.list':                                                          PUBLIC,
  'GET /api/v1/admin/countries  AdminCountriesController.list':                                               ADMINISTRATORS,
  'PATCH /api/v1/admin/countries/:code  AdminCountriesController.update':                                     ADMINISTRATORS,
  // Primary teacher (owner decision 2026-11-19): Administrators choose a school's primary teacher (users.manageTeachers);
  // the teacher's own schools and role: students.viewScoped (ADMIN holds it — the service answers 403 ROLE_NOT_SUPPORTED).
  'POST /api/v1/admin/teacher-assignments/:id/primary  TeacherSchoolsController.makePrimary':                  ADMINISTRATORS,
  'GET /api/v1/teacher/schools  TeacherOwnSchoolsController.list':                                            ADMINISTRATORS,
  // Test Management, Phase 1 (WS3, owner-approved plan 2026-11-19): tests.view / tests.manage / tests.manageMarkers —
  // Administrators (every subject) and Head Coaches (HEAD_COACH is not a baseline caller; the subjects they head, checked
  // by the service). Coaches, Students and unknown roles: 403.
  'GET /api/v1/admin/tests/subjects  TestsController.subjects':                                                 ADMINISTRATORS,
  'GET /api/v1/admin/tests  TestsController.list':                                                              ADMINISTRATORS,
  'POST /api/v1/admin/tests  TestsController.create':                                                           ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id  TestsController.get':                                                           ADMINISTRATORS,
  'PATCH /api/v1/admin/tests/:id  TestsController.update':                                                      ADMINISTRATORS,
  'DELETE /api/v1/admin/tests/:id  TestsController.remove':                                                     ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/publish  TestsController.publish':                                              ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/unpublish  TestsController.unpublish':                                          ADMINISTRATORS,
  // Archive a test (owner 2026-11-29): tests.manage (Head Coaches: their subjects, service check); restorable.
  'POST /api/v1/admin/tests/:id/archive  TestsController.archive':                                              ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/restore  TestsController.restore':                                              ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/questions  TestsController.addQuestion':                                        ADMINISTRATORS,
  'PUT /api/v1/admin/tests/:id/questions/order  TestsController.reorderQuestions':                              ADMINISTRATORS,
  // Set every question at once (owner 2026-11-27; after submissions: Super Administrators only, checked in the service).
  // The bank list (owner 2026-11-27): Super Administrators only (@Roles).
  'GET /api/v1/admin/banking/banks  AdminBanksController.banks':                                                 SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/banking/banks  AdminBanksController.setBanks':                                              SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/tests/:id/questions  TestsController.setQuestions':                                         ADMINISTRATORS,
  'PATCH /api/v1/admin/tests/:id/questions/:questionId  TestsController.updateQuestion':                        ADMINISTRATORS,
  'DELETE /api/v1/admin/tests/:id/questions/:questionId  TestsController.removeQuestion':                       ADMINISTRATORS,
  'PUT /api/v1/admin/tests/:id/files/:kind  TestsController.putFile':                                           ADMINISTRATORS,
  'DELETE /api/v1/admin/tests/:id/files/:kind  TestsController.removeFile':                                     ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/files/:kind  TestsController.file':                                              ADMINISTRATORS,
  'GET /api/v1/admin/test-markers  TestMarkersController.list':                                                 ADMINISTRATORS,
  'GET /api/v1/admin/test-markers/candidates  TestMarkersController.candidates':                                ADMINISTRATORS,
  'POST /api/v1/admin/test-markers  TestMarkersController.grant':                                               ADMINISTRATORS,
  'POST /api/v1/admin/test-markers/:id/revoke  TestMarkersController.revoke':                                   ADMINISTRATORS,
  // Test Management, Phase 2 (WS3, 2026-11-19): extensions (tests.extensions) and tracking (tests.viewSubmissions) —
  // Administrators (every subject) and Head Coaches (not baseline callers; the subjects they head, checked by the service).
  'GET /api/v1/admin/tests/:id/extensions  AdminTestExtensionsController.list':                                 ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/extension-targets  AdminTestExtensionsController.targets':                       ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/extensions  AdminTestExtensionsController.create':                              ADMINISTRATORS,
  'PATCH /api/v1/admin/tests/:id/extensions/:extensionId  AdminTestExtensionsController.update':                ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/extensions/:extensionId/cancel  AdminTestExtensionsController.cancel':          ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/submissions  AdminTestSubmissionsController.list':                               ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/submissions/:submissionId  AdminTestSubmissionsController.get':                  ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/submissions/:submissionId/versions/:versionId/pages/:page  AdminTestSubmissionsController.page': ADMINISTRATORS,
  // The student's own tests (tests.submit: Students only).
  'GET /api/v1/me/tests  MyTestsController.list':                                                               STUDENTS_ONLY,
  'GET /api/v1/me/tests/:id  MyTestsController.get':                                                            STUDENTS_ONLY,
  'GET /api/v1/me/tests/:id/paper  MyTestsController.paper':                                                    STUDENTS_ONLY,
  'GET /api/v1/me/tests/:id/uploads/:uploadKey  MyTestsController.pending':                                     STUDENTS_ONLY,
  'POST /api/v1/me/tests/:id/uploads/:uploadKey/pages/:page  MyTestsController.upload':                         STUDENTS_ONLY,
  'DELETE /api/v1/me/tests/:id/uploads/:uploadKey/pages/:page  MyTestsController.removePage':                   STUDENTS_ONLY,
  'POST /api/v1/me/tests/:id/submission  MyTestsController.submit':                                             STUDENTS_ONLY,
  'GET /api/v1/me/tests/:id/versions/:versionId/pages/:page  MyTestsController.page':                           STUDENTS_ONLY,
  // Teachers for their students (tests.submitForStudents: Teachers only — not a baseline caller, so nobody here).
  'GET /api/v1/teacher/tests  TeacherTestsController.list':                                                     NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/tests/:id/paper  TeacherTestsController.paper':                                          NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/tests/:id/students  TeacherTestsController.students':                                    NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/tests/:id/students/:studentId  TeacherTestsController.student':                           NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/tests/:id/students/:studentId/uploads/:uploadKey  TeacherTestsController.pending':        NOBODY_BY_DEFAULT,
  'POST /api/v1/teacher/tests/:id/students/:studentId/uploads/:uploadKey/pages/:page  TeacherTestsController.upload': NOBODY_BY_DEFAULT,
  'DELETE /api/v1/teacher/tests/:id/students/:studentId/uploads/:uploadKey/pages/:page  TeacherTestsController.removePage': NOBODY_BY_DEFAULT,
  'POST /api/v1/teacher/tests/:id/students/:studentId/submission  TeacherTestsController.submit':                NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/tests/:id/students/:studentId/versions/:versionId/pages/:page  TeacherTestsController.page': NOBODY_BY_DEFAULT,
  // Test Management, Phase 3 (WS3, 2026-11-19): distribution (tests.distribute) and review (tests.review) — Administrators
  // (every subject) and Head Coaches (not baseline callers; the subjects they head, checked by the service). Choosing /
  // adjusting the mark (tests.adjustMarks): the subject's Head Coach only — no baseline caller (G4: Administrators never).
  'GET /api/v1/admin/tests/:id/marking  AdminTestMarkingController.overview':                                   ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/distribute  AdminTestMarkingController.distribute':                     ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/assign  AdminTestMarkingController.assign':                             ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/marking/submissions  AdminTestMarkingController.list':                           ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/marking/submissions/:submissionId  AdminTestMarkingController.get':              ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/reassign  AdminTestMarkingController.reassign': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/approve  AdminTestMarkingController.approve':  ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/return  AdminTestMarkingController.returnForCorrection': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/second-marking  AdminTestMarkingController.secondMarking': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/choose  AdminTestMarkingController.choose':    NOBODY_BY_DEFAULT,
  'POST /api/v1/admin/tests/:id/marking/submissions/:submissionId/unlock  AdminTestMarkingController.unlock':    ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/marking/history  AdminTestMarkingController.history':                            ADMINISTRATORS,
  // Blind marking (tests.mark: Coaches only; authorisation AND assignment checked by the service on every request).
  'GET /api/v1/marking/queue  MarkingController.queue':                                                         COACHES_ONLY,
  'GET /api/v1/marking/submissions/:code  MarkingController.get':                                               COACHES_ONLY,
  'GET /api/v1/marking/submissions/:code/pages/:page  MarkingController.page':                                  COACHES_ONLY,
  'GET /api/v1/marking/submissions/:code/paper  MarkingController.paper':                                       COACHES_ONLY,
  'GET /api/v1/marking/submissions/:code/marking-guide  MarkingController.guide':                               COACHES_ONLY,
  'PUT /api/v1/marking/submissions/:code/marking  MarkingController.save':                                      COACHES_ONLY,
  'POST /api/v1/marking/submissions/:code/marking/submit  MarkingController.submit':                            COACHES_ONLY,
  // Test Management, Phase 4 (WS3, 2026-11-19): publication (tests.publishResults), results with identity and reports
  // (tests.viewResults), rankings (tests.viewRankings) — Administrators (every subject) and Head Coaches (not baseline
  // callers; the subjects they head, checked by the service). The override (tests.overridePublication): Administrators only
  // (a Head Coach never: not in their grants, NEVER_GRANTABLE).
  'GET /api/v1/admin/tests/:id/results  AdminTestResultsController.list':                                       ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/results/preview  AdminTestResultsController.preview':                            ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/results/publish  AdminTestResultsController.publish':                           ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/results/publish/override  AdminTestResultsController.publishWithOverride':      ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/results/publications  AdminTestResultsController.publications':                  ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/results/rankings  AdminTestResultsController.rankings':                          ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/results/report  AdminTestResultsController.report':                              ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/results/export.csv  AdminTestResultsController.exportCsv':                       ADMINISTRATORS,
  'GET /api/v1/admin/test-reports  AdminTestReportsController.reports':                                         ADMINISTRATORS,
  // Programme marks reports (owner 2026-11-29): tests.viewResults — Administrators every programme, Head Coaches the
  // programmes they head (checked by the service); Coaches and Teachers have no access.
  'GET /api/v1/admin/marks-reports/options  MarksReportsController.options':                                 ADMINISTRATORS,
  'POST /api/v1/admin/marks-reports/report  MarksReportsController.report':                                  ADMINISTRATORS,
  'POST /api/v1/admin/marks-reports/export  MarksReportsController.export':                                  ADMINISTRATORS,
  'GET /api/v1/admin/marks-reports/templates  MarksReportsController.templates':                             ADMINISTRATORS,
  'POST /api/v1/admin/marks-reports/templates  MarksReportsController.createTemplate':                       ADMINISTRATORS,
  'PUT /api/v1/admin/marks-reports/templates/:id  MarksReportsController.updateTemplate':                    ADMINISTRATORS,
  'DELETE /api/v1/admin/marks-reports/templates/:id  MarksReportsController.deleteTemplate':                 ADMINISTRATORS,
  // Suspected to Cheat / Coming to Camp of a paper (owner 2026-11-30): tests.viewResults + the service's subject check.
  'GET /api/v1/admin/marks-reports/flags/:submissionId  MarksReportsController.getFlags':                    ADMINISTRATORS,
  'PUT /api/v1/admin/marks-reports/flags/:submissionId  MarksReportsController.setFlags':                    ADMINISTRATORS,
  // A Coach's marks report access and the mark changes Coaches made (owner 2026-11-30): tests.viewResults + the service's subject check.
  'GET /api/v1/admin/marks-reports/access  MarksReportsController.listAccess':                               ADMINISTRATORS,
  'PUT /api/v1/admin/marks-reports/access  MarksReportsController.setAccess':                                ADMINISTRATORS,
  'GET /api/v1/admin/marks-reports/mark-changes  MarksReportsController.markChanges':                        ADMINISTRATORS,
  // Archived marks (owner 2026-11-29): tests.view; the service limits a Head Coach to the subjects they head.
  'GET /api/v1/admin/test-submissions/archived-marks  AdminSubmissionSearchController.archived':         ADMINISTRATORS,
  'GET /api/v1/admin/test-dashboard  AdminTestReportsController.dashboard':                                     ADMINISTRATORS,
  // Students: their own published results (tests.viewOwnResults) and their dashboard (tests.submit).
  'GET /api/v1/me/test-results  MyTestResultsController.list':                                                  STUDENTS_ONLY,
  'GET /api/v1/me/test-results/:testId  MyTestResultsController.get':                                           STUDENTS_ONLY,
  'GET /api/v1/me/test-dashboard  MyTestResultsController.dashboard':                                           STUDENTS_ONLY,
  // Teachers (not baseline callers): their schools' published results (tests.viewSchoolResults) and their dashboard.
  'GET /api/v1/teacher/test-results  TeacherTestResultsController.list':                                        NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/test-results/:testId  TeacherTestResultsController.results':                             NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/test-results/:testId/students/:studentId  TeacherTestResultsController.result':          NOBODY_BY_DEFAULT,
  'GET /api/v1/teacher/test-dashboard  TeacherTestResultsController.dashboard':                                 NOBODY_BY_DEFAULT,
  // Coaches: their own marking dashboard (tests.mark; Administrators never mark).
  'GET /api/v1/marking/dashboard  MarkingDashboardController.dashboard':                                        COACHES_ONLY,
  // Generic bulk engine (2026-11-19): users.bulkManage on every route (Administrators, Super Admins); each action's own
  // permission(s) and each record's single-route policy are checked in BulkOperationsService / BulkOperationsWorker
  'GET /api/v1/admin/bulk/actions  BulkController.actions':                                                   ADMINISTRATORS,
  'GET /api/v1/admin/bulk/operations  BulkController.list':                                                   ADMINISTRATORS,
  'GET /api/v1/admin/bulk/operations/:id  BulkController.get':                                                ADMINISTRATORS,
  'GET /api/v1/admin/bulk/operations/:id/items  BulkController.items':                                        ADMINISTRATORS,
  'POST /api/v1/admin/bulk/operations/:id/cancel  BulkController.cancel':                                     ADMINISTRATORS,
  'POST /api/v1/admin/bulk/:entityType/preview  BulkController.preview':                                      ADMINISTRATORS,
  'POST /api/v1/admin/bulk/:entityType/export  BulkController.export':                                        ADMINISTRATORS,
  'POST /api/v1/admin/bulk/:entityType  BulkController.execute':                                              ADMINISTRATORS,  // Locked test submissions (owner 2026-11-21): an Administrator authorizes / cancels one more version of a submitted
  // answer (tests.authorizeResubmission: ADMIN and SUPER_ADMIN, never grantable), and revokes / restores a teacher's
  // test submission for students without touching the account (users.manageTeachers).
  'POST /api/v1/admin/tests/:id/submissions/:submissionId/resubmission  AdminTestSubmissionsController.authorizeResubmission': ADMINISTRATORS,
  'DELETE /api/v1/admin/tests/:id/submissions/:submissionId/resubmission  AdminTestSubmissionsController.cancelResubmission': ADMINISTRATORS,
  'GET /api/v1/admin/teachers/:id/test-submission  TeacherDelegationsController.testSubmission':              ADMINISTRATORS,
  'PUT /api/v1/admin/teachers/:id/test-submission  TeacherDelegationsController.setTestSubmission':           ADMINISTRATORS,
  // Olympiad levels (owner 2026-11-21): a student's level, its suggestion and history; set it or follow the grade again.
  'GET /api/v1/admin/students/:id/olympiad-level  OlympiadLevelController.view':                               ADMINS_AND_COACHES,
  'PUT /api/v1/admin/students/:id/olympiad-level  OlympiadLevelController.set':                                ADMINS_AND_COACHES,
  // Administrator-managed divisions (owner 2026-11-21/22): create one (divisions.manage).
  'POST /api/v1/admin/divisions  DivisionsController.create':                                                   ADMINISTRATORS,
  // The courses each division offers (divisions.manage); a coach on many course x division pairs at once
  // (mentorAssignments.manage: Administrators; Head Coaches too — not a baseline caller).
  'GET /api/v1/admin/divisions/:id/courses  DivisionsController.courses':                                       ADMINISTRATORS,
  'PUT /api/v1/admin/divisions/:id/courses  DivisionsController.setCourses':                                    ADMINISTRATORS,
  'POST /api/v1/admin/mentor-assignments/bulk  MentorAssignmentsController.bulkAssign':                         ADMINISTRATORS,
  // The Student Profile Overview (owner 2026-11-22): every signed-in caller; the service decides who may view whom (404).
  'GET /api/v1/students/:id/overview  StudentOverviewController.view':                                          SIGNED_IN,
  // Table layouts (owner 2026-11-22): own layouts (users.view), the organization default (settings.manage).
  'GET /api/v1/me/table-layouts/:table  TableLayoutsController.mine':                                           ADMINISTRATORS,
  'PUT /api/v1/me/table-layouts/:table  TableLayoutsController.saveMine':                                       ADMINISTRATORS,
  'DELETE /api/v1/me/table-layouts/:table  TableLayoutsController.resetMine':                                   ADMINISTRATORS,
  'PUT /api/v1/admin/table-layouts/:table  TableLayoutsController.saveOrg':                                     ADMINISTRATORS,
  'DELETE /api/v1/admin/table-layouts/:table  TableLayoutsController.resetOrg':                                 ADMINISTRATORS,
  // Custom reports (owner 2026-11-22): building (reports.build); a shared report's grants decide the rest (signed in).
  'GET /api/v1/reports/sources  CustomReportsController.sources':                                               ADMINISTRATORS,
  'POST /api/v1/reports  CustomReportsController.create':                                                       ADMINISTRATORS,
  'POST /api/v1/reports/preview  CustomReportsController.preview':                                              ADMINISTRATORS,
  'GET /api/v1/reports  CustomReportsController.list':                                                          SIGNED_IN,
  'GET /api/v1/reports/:id  CustomReportsController.get':                                                       SIGNED_IN,
  'PUT /api/v1/reports/:id  CustomReportsController.update':                                                    SIGNED_IN,
  'DELETE /api/v1/reports/:id  CustomReportsController.remove':                                                 SIGNED_IN,
  'POST /api/v1/reports/:id/preview  CustomReportsController.previewFor':                                       SIGNED_IN,
  'GET /api/v1/reports/:id/run  CustomReportsController.run':                                                   SIGNED_IN,
  'GET /api/v1/reports/:id/export  CustomReportsController.export':                                             SIGNED_IN,
  'GET /api/v1/reports/:id/grants  CustomReportsController.grants':                                             SIGNED_IN,
  'PUT /api/v1/reports/:id/grants  CustomReportsController.setGrants':                                          SIGNED_IN,
  // Submission reports and sharing (owner 2026-11-28): signed in; the report's grants decide in the service (404 / 403).
  'GET /api/v1/reports/:id/summary  CustomReportsController.summary':                                            SIGNED_IN,
  'GET /api/v1/reports/:id/access-log  CustomReportsController.accessLog':                                       SIGNED_IN,
  // A December Camp report row's parental form or letter (owner 2026-12-26): signed in; the report and its rows decide.
  'GET /api/v1/reports/:id/camp-files/:invitationId/:kind  CustomReportsController.campFile':                    SIGNED_IN,
  // Invite a saved report's students to a camp (owner 2027-01-01): campInvitations.select — Administrators by default.
  'GET /api/v1/reports/:id/students  CustomReportsController.reportStudents':                                    ADMINISTRATORS,
  'POST /api/v1/reports/:id/camp-assignments  CustomReportsController.assignToCamp':                             ADMINISTRATORS,
  'POST /api/v1/reports/:id/grants/:grantId/revoke  CustomReportsController.revokeGrant':                        SIGNED_IN,
  // Registration data (owner 2026-11-23): registrationData.manage — Super Administrators only (never grantable).
  'GET /api/v1/admin/registration-data/fields  RegistrationDataController.fields':                               SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/registration-data/query  RegistrationDataController.query':                                SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/registration-data/export  RegistrationDataController.export':                              SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/registration-data/users/:id  RegistrationDataController.record':                            SUPER_ADMIN_ONLY,
  'PATCH /api/v1/admin/registration-data/users/:id  RegistrationDataController.update':                          SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/registration-data/saved-filters  RegistrationDataController.listFilters':                   SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/registration-data/saved-filters  RegistrationDataController.createFilter':                 SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/registration-data/saved-filters/:id  RegistrationDataController.updateFilter':              SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/registration-data/saved-filters/:id  RegistrationDataController.removeFilter':           SUPER_ADMIN_ONLY,
  // Share a saved view through Reports (owner 2026-12-15).
  'POST /api/v1/admin/registration-data/saved-filters/:id/report  RegistrationDataController.shareFilter':              SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/registration-data/layouts/:category  RegistrationDataController.layout':                    SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/registration-data/layouts/:category  RegistrationDataController.saveLayout':                SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/registration-data/layouts/:category  RegistrationDataController.resetLayout':            SUPER_ADMIN_ONLY,
  // Coaches across their programmes (owner 2026-11-23): the coach's Students and Test results pages (students.viewProgramme,
  // tests.viewProgrammeResults: Coaches only); a coach's programme access (users.manageCoaches: Administrators; Head Coaches,
  // the programmes they head — HEAD_COACH is not a baseline caller).
  'GET /api/v1/coach/students  CoachStudentsController.students':                                                COACHES_ONLY,
  'GET /api/v1/coach/test-results  CoachTestResultsController.list':                                             COACHES_ONLY,
  'GET /api/v1/coach/test-results/:testId  CoachTestResultsController.results':                                  COACHES_ONLY,
  'GET /api/v1/coach/test-results/:testId/students/:studentId  CoachTestResultsController.result':               COACHES_ONLY,
  'GET /api/v1/admin/coaches/:id/programme-access  CoachAccessController.get':                                   ADMINISTRATORS,
  'PUT /api/v1/admin/coaches/:id/programme-access  CoachAccessController.set':                                   ADMINISTRATORS,
  // News subscribers (owner 2026-11-23): subscribe / unsubscribe are public; the list and mailings need subscribers.manage.
  'POST /api/v1/public/subscribe  PublicSubscribersController.subscribe':                                       PUBLIC,
  'POST /api/v1/public/unsubscribe  PublicSubscribersController.unsubscribe':                                   PUBLIC,
  'POST /api/v1/public/unsubscribe/one-click  PublicSubscribersController.oneClick':                            PUBLIC,
  'GET /api/v1/admin/subscribers  AdminSubscribersController.list':                                             ADMINISTRATORS,
  'GET /api/v1/admin/subscribers/summary  AdminSubscribersController.summary':                                  ADMINISTRATORS,
  'GET /api/v1/admin/subscribers/export  AdminSubscribersController.export':                                    ADMINISTRATORS,
  'POST /api/v1/admin/subscribers  AdminSubscribersController.create':                                          ADMINISTRATORS,
  'POST /api/v1/admin/subscribers/import  AdminSubscribersController.import':                                   ADMINISTRATORS,
  'GET /api/v1/admin/subscribers/mailings  AdminSubscribersController.listMailings':                            ADMINISTRATORS,
  'POST /api/v1/admin/subscribers/mailings/preview  AdminSubscribersController.preview':                        ADMINISTRATORS,
  'POST /api/v1/admin/subscribers/mailings/test  AdminSubscribersController.sendTest':                           ADMINISTRATORS,
  'POST /api/v1/admin/subscribers/mailings  AdminSubscribersController.createMailing':                           ADMINISTRATORS,
  'GET /api/v1/admin/subscribers/mailings/:id  AdminSubscribersController.mailing':                             ADMINISTRATORS,
  'POST /api/v1/admin/subscribers/mailings/:id/cancel  AdminSubscribersController.cancel':                      ADMINISTRATORS,
  'PATCH /api/v1/admin/subscribers/:id  AdminSubscribersController.update':                                     ADMINISTRATORS,
  'DELETE /api/v1/admin/subscribers/:id  AdminSubscribersController.remove':                                    ADMINISTRATORS,
  // View as, read only (owner 2026-11-23): start (users.impersonate: Administrators and Super Admins; a Head Coach only by
  // an individual GRANT); the viewing tab's exchange and end are public (the ticket / the viewing token authenticates).
  'POST /api/v1/admin/users/:id/view-as  ViewAsAdminController.start':                                          ADMINISTRATORS,
  'POST /api/v1/auth/view-as/exchange  ViewAsAuthController.exchange':                                          PUBLIC,
  'POST /api/v1/auth/view-as/end  ViewAsAuthController.end':                                                    PUBLIC,
  // Activate now (owner 2026-11-24): users.manage at the route, users.changeStatus and the role rule in the service.
  'POST /api/v1/admin/users/:id/activate-now  UsersController.activateNow':                                    ADMINISTRATORS,
  // Banking information (owner 2026-11-25): the person's own — @Roles('TEACHER', 'MENTOR', 'HEAD_COACH'): of the
  // baseline callers only MENTOR is admitted — and the administrators' masked view (users.manage).
  'GET /api/v1/me/banking  MyBankingController.mine':                                                           BANKING_ROLES_ONLY,
  'PUT /api/v1/me/banking  MyBankingController.save':                                                           BANKING_ROLES_ONLY,
  'GET /api/v1/admin/users/:id/banking  AdminBankingController.view':                                           ADMINISTRATORS,
  'PUT /api/v1/admin/users/:id/banking  AdminBankingController.update':                                         ADMINISTRATORS,  // Question-level marking (design Rev 5.2, 2027-01; QUESTION_MARKING_ENABLED): the coach's shared pool (tests.mark:
  // Coaches only; question authorisation, subject authorisation and the CURRENT claim checked by the service on every
  // request) and the staff routes (tests.view / manage / distribute / review: Administrators and the subject's Head
  // Coach; deciding after a second assessment: tests.adjustMarks — the subject's Head Coach only, G4).
  'GET /api/v1/marking/tasks  QuestionMarkingController.queue':                                                  COACHES_ONLY,
  'POST /api/v1/marking/tasks/:code/:ref/claim  QuestionMarkingController.claim':                                COACHES_ONLY,
  // A marking coach moves a paper sent to the wrong test, before it is marked (owner 2026-11-29): tests.mark + the service checks.
  'GET /api/v1/marking/tasks/:code/:ref/move  QuestionMarkingController.moveOptions':                           COACHES_ONLY,
  'POST /api/v1/marking/tasks/:code/:ref/move  QuestionMarkingController.move':                                  COACHES_ONLY,
  // Archive a test, for the Coaches and Head Coaches who mark (owner 2026-11-29): tests.mark + the service's subject check.
  'GET /api/v1/marking/tests  CoachTestArchiveController.list':                                                 COACHES_ONLY,
  'POST /api/v1/marking/tests/:id/archive  CoachTestArchiveController.archive':                                 COACHES_ONLY,
  'POST /api/v1/marking/tests/:id/restore  CoachTestArchiveController.restore':                                 COACHES_ONLY,
  // Suspected to Cheat / Coming to Camp from the marking screens (owner 2026-11-30): tests.mark + the service's subject check.
  'GET /api/v1/marking/papers/:code/flags  MarkingPaperFlagsController.get':                                    COACHES_ONLY,
  'PUT /api/v1/marking/papers/:code/flags  MarkingPaperFlagsController.set':                                    COACHES_ONLY,
  // The marks report for Coaches given a subject's report (owner 2026-11-30): tests.mark + the service's grant check.
  'GET /api/v1/marking/marks-reports/options  CoachMarksReportsController.options': COACHES_ONLY,
  'POST /api/v1/marking/marks-reports/report  CoachMarksReportsController.report': COACHES_ONLY,
  'POST /api/v1/marking/marks-reports/export  CoachMarksReportsController.export': COACHES_ONLY,
  'GET /api/v1/marking/marks-reports/templates  CoachMarksReportsController.templates': COACHES_ONLY,
  'POST /api/v1/marking/marks-reports/templates  CoachMarksReportsController.createTemplate': COACHES_ONLY,
  'PUT /api/v1/marking/marks-reports/templates/:id  CoachMarksReportsController.updateTemplate': COACHES_ONLY,
  'DELETE /api/v1/marking/marks-reports/templates/:id  CoachMarksReportsController.deleteTemplate': COACHES_ONLY,
  'GET /api/v1/marking/marks-reports/flags/:submissionId  CoachMarksReportsController.getFlags': COACHES_ONLY,
  'PUT /api/v1/marking/marks-reports/flags/:submissionId  CoachMarksReportsController.setFlags': COACHES_ONLY,
  'GET /api/v1/marking/marks-reports/mark-changes  CoachMarksReportsController.markChanges': COACHES_ONLY,
  'POST /api/v1/marking/marks-reports/mark-changes  CoachMarksReportsController.change': COACHES_ONLY,
  'GET /api/v1/marking/marks-reports/papers/:testId/:submissionId  CoachReportPaperController.get': COACHES_ONLY,
  'GET /api/v1/marking/marks-reports/papers/:testId/:submissionId/versions/:versionId/pages/:page  CoachReportPaperController.page': COACHES_ONLY,
  'GET /api/v1/marking/tasks/:code/:ref  QuestionMarkingController.detail':                                      COACHES_ONLY,
  'GET /api/v1/marking/tasks/:code/:ref/pages/:page  QuestionMarkingController.page':                            COACHES_ONLY,
  'GET /api/v1/marking/tasks/:code/:ref/paper  QuestionMarkingController.paper':                                 COACHES_ONLY,
  'GET /api/v1/marking/tasks/:code/:ref/marking-guide  QuestionMarkingController.guide':                         COACHES_ONLY,
  'POST /api/v1/marking/tasks/:code/:ref/heartbeat  QuestionMarkingController.heartbeat':                        COACHES_ONLY,
  'PUT /api/v1/marking/tasks/:code/:ref/marks  QuestionMarkingController.marks':                                 COACHES_ONLY,
  'POST /api/v1/marking/tasks/:code/:ref/submit  QuestionMarkingController.submit':                              COACHES_ONLY,
  'POST /api/v1/marking/tasks/:code/:ref/release  QuestionMarkingController.release':                            COACHES_ONLY,
  'GET /api/v1/admin/tests/:id/question-marking  AdminQuestionMarkingController.overview':                       ADMINISTRATORS,
  'PATCH /api/v1/admin/tests/:id/question-marking/mode  AdminQuestionMarkingController.mode':                    ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/markers  AdminQuestionMarkingController.markers':                ADMINISTRATORS,
  'PUT /api/v1/admin/tests/:id/question-marking/questions/:questionId/markers  AdminQuestionMarkingController.setMarkers': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/generate  AdminQuestionMarkingController.generate':       ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/tasks  AdminQuestionMarkingController.tasks':                    ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/tasks/:taskId  AdminQuestionMarkingController.task':             ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/assign  AdminQuestionMarkingController.assign':   ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/release  AdminQuestionMarkingController.release': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/review-hold  AdminQuestionMarkingController.hold': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/approve  AdminQuestionMarkingController.approve': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/return  AdminQuestionMarkingController.returnTask': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/second-assessment  AdminQuestionMarkingController.second': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/cancel-second  AdminQuestionMarkingController.cancelSecond': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/decide  AdminQuestionMarkingController.decide':   NOBODY_BY_DEFAULT,
  'POST /api/v1/admin/tests/:id/question-marking/tasks/:taskId/reopen  AdminQuestionMarkingController.reopen':   ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/progress  AdminQuestionMarkingController.progress':              ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/history  AdminQuestionMarkingController.history':                ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/question-marking/papers/:submissionId/pages/:page  AdminQuestionMarkingController.page': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/questions/:questionId/wording-correction  AdminQuestionMarkingController.wording': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/question-marking/structure-correction  AdminQuestionMarkingController.structure': ADMINISTRATORS,
  // Approve many questions (owner 2026-11-28): tests.review, each approved as on its own.
  'POST /api/v1/admin/tests/:id/question-marking/tasks/approve-many  AdminQuestionMarkingController.approveMany': ADMINISTRATORS,
  // Administrator assignment corrections (owner 2026-11-29): assignments.publish; the service admits ADMIN and SUPER_ADMIN only.
  'POST /api/v1/assignments/:id/corrections/preview  AssignmentsController.previewCorrection':                 ADMINISTRATORS,
  'POST /api/v1/assignments/:id/corrections  AssignmentsController.correct':                                    ADMINISTRATORS,
  // Administrator test corrections (owner 2026-11-28): tests.manage at the guard; the service admits ADMIN and SUPER_ADMIN only.
  'POST /api/v1/admin/tests/:id/corrections/preview  TestsController.previewCorrection':                         ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/corrections  TestsController.correct':                                            ADMINISTRATORS,
  // Reassign a submission (owner 2026-11-28): tests.reassignSubmission — ADMIN and SUPER_ADMIN only, never grantable.
  'POST /api/v1/admin/test-submissions/reassign  AdminSubmissionSearchController.reassignMany':                    ADMINISTRATORS,
  'GET /api/v1/admin/test-submissions  AdminSubmissionSearchController.search':                                         ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/submissions/:submissionId/reassignment  AdminTestSubmissionsController.reassignmentOptions': ADMINISTRATORS,
  'POST /api/v1/admin/tests/:id/submissions/:submissionId/reassignment  AdminTestSubmissionsController.reassign':      ADMINISTRATORS,
  'GET /api/v1/admin/tests/:id/submissions/:submissionId/reassignment/history  AdminTestSubmissionsController.reassignmentHistory': ADMINISTRATORS,
  // Google Workspace integration (2027-01; owner decisions 2026-12-01): settings.manageSystem — Super Administrators only.
  'GET /api/v1/admin/google-workspace  GoogleWorkspaceController.overview':                                          SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/google-workspace/connection  GoogleWorkspaceController.connect':                                SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/google-workspace/connection  GoogleWorkspaceController.disconnect':                          SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/tests  GoogleWorkspaceController.tests':                                       SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/sheets  GoogleWorkspaceController.sheets':                                     SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sheets  GoogleWorkspaceController.createSheet':                               SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/sheets/:id  GoogleWorkspaceController.sheet':                                  SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sheets/:id/regenerate  GoogleWorkspaceController.regenerate':                 SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/google-workspace/sheets/:id/columns  GoogleWorkspaceController.columns':                        SUPER_ADMIN_ONLY,
  'PATCH /api/v1/admin/google-workspace/sheets/:id/status  GoogleWorkspaceController.status':                        SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/sheets/:id/collaborators  GoogleWorkspaceController.collaborators':            SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sheets/:id/collaborators  GoogleWorkspaceController.addCollaborator':         SUPER_ADMIN_ONLY,
  'PATCH /api/v1/admin/google-workspace/sheets/:id/collaborators/:collaboratorId  GoogleWorkspaceController.updateCollaborator': SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/google-workspace/sheets/:id/collaborators/:collaboratorId  GoogleWorkspaceController.removeCollaborator': SUPER_ADMIN_ONLY,
  // Google Workspace stage 2, paper copies in Drive: settings.manageSystem — Super Administrators only.
  'GET /api/v1/admin/google-workspace/sheets/:id/papers  GoogleWorkspaceController.paperCopies':                   SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sheets/:id/papers/backfill  GoogleWorkspaceController.backfillPapers':      SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sheets/:id/papers/reconcile  GoogleWorkspaceController.reconcilePapers':    SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/papers/:copyId/retry  GoogleWorkspaceController.retryPaper':                SUPER_ADMIN_ONLY,
  // Google Workspace stage 3, synchronisation: settings.manageSystem — Super Administrators only.
  'POST /api/v1/admin/google-workspace/sheets/:id/sync  GoogleWorkspaceController.syncSheet':                           SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sync/reconcile  GoogleWorkspaceController.reconcileAll':                         SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/sync/runs  GoogleWorkspaceController.syncRuns':                                   SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-workspace/sync/changes  GoogleWorkspaceController.syncChanges':                             SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-workspace/sync/changes/:changeId/resolve  GoogleWorkspaceController.resolveChange':        SUPER_ADMIN_ONLY,
  // Six-stage camp selection (owner decision 3, 2026-12-01): tests.viewResults; the service admits Administrators and the subject's Head Coach.
  'GET /api/v1/admin/camp-selection/:submissionId  CampSelectionController.view':                                       ADMINISTRATORS,
  'PUT /api/v1/admin/camp-selection/:submissionId  CampSelectionController.update':                                     ADMINISTRATORS,
  // The Apps Script change notice: @Public, HMAC-signed, carries no data that is trusted (404 while not configured).
  'POST /api/v1/integrations/google-sheets/notice  SheetNoticeController.notice':                                       PUBLIC,
  // Google Workspace stage 4: decisions on mark changes proposed in a spreadsheet — tests.viewResults; the service admits the subject's Head Coach or an Administrator.
  'POST /api/v1/admin/marks-reports/mark-changes/:id/approve  MarksReportsController.approveMarkChange':            ADMINISTRATORS,
  'POST /api/v1/admin/marks-reports/mark-changes/:id/reject  MarksReportsController.rejectMarkChange':              ADMINISTRATORS,
  // Google Workspace stage 5: the Administrators' queue of student details and new students proposed in spreadsheets — users.manage.
  'GET /api/v1/admin/student-change-requests  StudentChangeController.list':                                    ADMINISTRATORS,
  'POST /api/v1/admin/student-change-requests/:id/approve  StudentChangeController.approve':                    ADMINISTRATORS,
  'POST /api/v1/admin/student-change-requests/:id/reject  StudentChangeController.reject':                      ADMINISTRATORS,
  // Sidebar Menu Management (owner 2026-12-06): one's own hidden menus (any signed-in user); managing them — settings.manage
  // (the service keeps the Super Administrator's sidebar to the Super Administrator). Navigation only.
  'GET /api/v1/me/sidebar  SidebarVisibilityController.mine':                                                   SIGNED_IN,
  'GET /api/v1/admin/sidebar-visibility  SidebarVisibilityController.list':                                     ADMINISTRATORS,
  'PUT /api/v1/admin/sidebar-visibility/:role  SidebarVisibilityController.save':                               ADMINISTRATORS,
  'DELETE /api/v1/admin/sidebar-visibility/:role  SidebarVisibilityController.reset':                           ADMINISTRATORS,
  // December Camp management (owner 2026-12-06/10/11): campInvitations.manage / .send are the Super Administrators' and,
  // since 2026-12-11, the Administrators' by default; ROF Staff and Head Coaches only by an individual grant (so of the
  // baseline callers: ADMIN). The private no-sign-in link is gone: students confirm signed in.
  'GET /api/v1/admin/camp-invitations/template  CampInvitationsController.template':                             ADMINISTRATORS,
  'PUT /api/v1/admin/camp-invitations/template  CampInvitationsController.saveTemplate':                         ADMINISTRATORS,
  'DELETE /api/v1/admin/camp-invitations/template  CampInvitationsController.restoreTemplate':                   ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/template/preview  CampInvitationsController.templatePreview':             ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/camps  CampInvitationsController.camps':                                   ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/camps  CampInvitationsController.createCamp':                             ADMINISTRATORS,
  'PUT /api/v1/admin/camp-invitations/camps/:campId  CampInvitationsController.saveCamp':                        ADMINISTRATORS,
  'DELETE /api/v1/admin/camp-invitations/camps/:campId  CampInvitationsController.deleteCamp':                   ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/senders  CampInvitationsController.senders':                               ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/senders  CampInvitationsController.grantSender':                          ADMINISTRATORS,
  'DELETE /api/v1/admin/camp-invitations/senders/:overrideId  CampInvitationsController.revokeSender':           ADMINISTRATORS,
  'PATCH /api/v1/admin/camp-invitations/invitations/:id/response  CampInvitationsController.correctResponse':    ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/invitations/:id/corrections  CampInvitationsController.corrections':       ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/options  CampInvitationsController.options':                               ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/schools  CampInvitationsController.schools':                               ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/candidates  CampInvitationsController.candidates':                         ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/candidates/ids  CampInvitationsController.candidateIds':                   ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/assignments  CampInvitationsController.assign':                           ADMINISTRATORS,
  'DELETE /api/v1/admin/camp-invitations/assignments/:id  CampInvitationsController.unassign':                   ADMINISTRATORS,
  'PATCH /api/v1/admin/camp-invitations/invitations/:id  CampInvitationsController.updateInvitation':            ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/review  CampInvitationsController.review':                                 ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/publish  CampInvitationsController.publish':                              ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/publications/:id  CampInvitationsController.publication':                  ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/dashboard  CampInvitationsController.dashboard':                           ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/invitations  CampInvitationsController.invitations':                       ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/invitations.csv  CampInvitationsController.invitationsCsv':                ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/invitations/:id/letter.pdf  CampInvitationsController.invitationPdf':      ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/emails  CampInvitationsController.emails':                                 ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/retry  CampInvitationsController.retry':                                  ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/invitations/:id/resend  CampInvitationsController.resend':                ADMINISTRATORS,
  // Move an invitation to another camp (owner 2026-12-23).
  'POST /api/v1/admin/camp-invitations/invitations/:id/move  CampInvitationsController.moveInvitation':          ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/reminders/students  CampInvitationsController.remindStudents':            ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/reminders/schools  CampInvitationsController.remindSchools':              ADMINISTRATORS,
  // Camp notices (owner 2026-12-11): tell chosen schools, LMS users and e-mail addresses about sent invitations, whenever
  // chosen; the letters as a ZIP; a school's letter. campInvitations.send (of the baseline callers: ADMIN).
  'GET /api/v1/admin/camp-invitations/recipient-users  CampInvitationsController.recipientUsers':                ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/notify  CampInvitationsController.notify':                                ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/notices  CampInvitationsController.noticeList':                            ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/notices/recipients/:recipientId/withdraw  CampInvitationsController.withdrawNotice': ADMINISTRATORS,
  'POST /api/v1/admin/camp-invitations/letters.zip  CampInvitationsController.lettersZip':                       ADMINISTRATORS,
  'GET /api/v1/admin/camp-invitations/school-letter.pdf  CampInvitationsController.schoolLetter':                ADMINISTRATORS,
  // The signed parental release form (owner 2026-12-12): campInvitations.send.
  'GET /api/v1/admin/camp-invitations/invitations/:id/parental-form  CampInvitationsController.parentalForm':     ADMINISTRATORS,
  // What a notice shared with the signed-in user (owner 2026-12-11): @Roles('TEACHER', 'MENTOR', 'HEAD_COACH',
  // 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN') — of the baseline callers, MENTOR and ADMIN; the service shows only the notices
  // to this user that are not withdrawn (another student's letter: 404).
  'GET /api/v1/me/shared-camp-invitations  SharedCampInvitationsController.mine':                                ADMINS_AND_COACHES,
  'GET /api/v1/me/shared-camp-invitations/:id/letter.pdf  SharedCampInvitationsController.letter':               ADMINS_AND_COACHES,
  // The signed-in student's own camp invitations (owner 2026-12-10): @Roles('STUDENT'); the service returns only the
  // caller's own published invitations (another student's is a 404).
  'GET /api/v1/me/camp-invitations  MyCampInvitationsController.mine':                                           STUDENTS_ONLY,
  'GET /api/v1/me/camp-invitations/:id  MyCampInvitationsController.one':                                        STUDENTS_ONLY,
  'GET /api/v1/me/camp-invitations/:id/letter.pdf  MyCampInvitationsController.letter':                          STUDENTS_ONLY,
  'POST /api/v1/me/camp-invitations/:id/answer  MyCampInvitationsController.answer':                             STUDENTS_ONLY,
  // The parental release form (owner 2026-12-12): the blank form, the upload and the student's own upload.
  'GET /api/v1/me/camp-invitations/:id/parental-form-blank.pdf  MyCampInvitationsController.parentalFormBlank':   STUDENTS_ONLY,
  'POST /api/v1/me/camp-invitations/:id/parental-form  MyCampInvitationsController.uploadParentalForm':          STUDENTS_ONLY,
  'GET /api/v1/me/camp-invitations/:id/parental-form  MyCampInvitationsController.parentalForm':                 STUDENTS_ONLY,
  // The school representatives (owner 2026-12-11): @Roles('TEACHER') — of the baseline callers, nobody; the service limits
  // a Teacher to the published invitations of the schools they are actively assigned to.
  'GET /api/v1/school/camp-invitations  SchoolCampInvitationsController.list':                                   TEACHERS_ONLY,
  'GET /api/v1/school/camp-invitations/:id/letter.pdf  SchoolCampInvitationsController.letter':                  TEACHERS_ONLY,
  'GET /api/v1/school/camp-invitations/:id/parental-form  SchoolCampInvitationsController.parentalForm':          TEACHERS_ONLY,
  // Google Contacts sync (owner 2026-12-14): googleContacts.manage — Super Administrators only (never grantable); Google's
  // return after the consent page is public (the one-time state started by a Super Administrator decides).
  'GET /api/v1/admin/google-contacts  GoogleContactsController.status':                                                 SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-contacts/connect  GoogleContactsController.connect':                                       SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-contacts/disconnect  GoogleContactsController.disconnect':                                 SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-contacts/dry-runs  GoogleContactsController.dryRun':                                       SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs  GoogleContactsController.runs':                                              SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs/:id  GoogleContactsController.run':                                           SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs/:id/proposals  GoogleContactsController.proposals':                           SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs/:id/proposals.csv  GoogleContactsController.proposalsCsv':                    SUPER_ADMIN_ONLY,
  // Google Contacts sync PR 2 (2026-12-21): choices, apply, undo, automatic saving, "not saved" (googleContacts.manage).
  'POST /api/v1/admin/google-contacts/runs/:id/choices  GoogleContactsController.choose':                               SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs/:id/summary  GoogleContactsController.summary':                               SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-contacts/runs/:id/apply  GoogleContactsController.apply':                                  SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/runs/:id/changes  GoogleContactsController.changes':                               SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/google-contacts/runs/:id/undo  GoogleContactsController.undo':                                    SUPER_ADMIN_ONLY,
  'PATCH /api/v1/admin/google-contacts/settings  GoogleContactsController.settings':                                    SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/google-contacts/skips  GoogleContactsController.skips':                                            SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/google-contacts/skips/:id  GoogleContactsController.removeSkip':                                SUPER_ADMIN_ONLY,
  'GET /api/v1/google-contacts/oauth/callback  GoogleContactsOAuthController.callback':                                 PUBLIC,
  // Communication Groups (owner 2026-12-13): administration (communicationGroups.manage) and every role (membership
  // and the group role decide in the service; an unknown role is refused).
  'POST /api/v1/admin/communication-groups  AdminCommunicationGroupsController.create':                                ADMINISTRATORS,
  'GET /api/v1/admin/communication-groups/people  AdminCommunicationGroupsController.people':                          ADMINISTRATORS,
  'GET /api/v1/admin/communication-groups/sources  AdminCommunicationGroupsController.sources':                        ADMINISTRATORS,
  'POST /api/v1/admin/communication-groups/:id/archive  AdminCommunicationGroupsController.archive':                   ADMINISTRATORS,
  'POST /api/v1/admin/communication-groups/:id/restore  AdminCommunicationGroupsController.restore':                   ADMINISTRATORS,
  'GET /api/v1/communication-groups  CommunicationGroupsController.list':                                              EVERY_ROLE,
  'GET /api/v1/communication-groups/:id  CommunicationGroupsController.overview':                                      EVERY_ROLE,
  'PATCH /api/v1/communication-groups/:id  CommunicationGroupsController.update':                                      EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/picture  CommunicationGroupsController.picture':                               EVERY_ROLE,
  'PUT /api/v1/communication-groups/:id/picture  CommunicationGroupsController.setPicture':                            EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/picture  CommunicationGroupsController.removePicture':                      EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/members  CommunicationGroupsController.members':                               EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/members/:userId/avatar  CommunicationGroupsController.memberAvatar':           EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/candidates  CommunicationGroupsController.candidates':                         EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/members  CommunicationGroupsController.addMembers':                           EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/members/import  CommunicationGroupsController.importMembers':                 EVERY_ROLE,
  'PATCH /api/v1/communication-groups/:id/members/:userId  CommunicationGroupsController.setRole':                     EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/members/:userId  CommunicationGroupsController.removeMember':               EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/messages  CommunicationGroupsController.messages':                             EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/messages  CommunicationGroupsController.post':                                EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/messages/:messageId/replies  CommunicationGroupsController.replies':           EVERY_ROLE,
  'PATCH /api/v1/communication-groups/:id/messages/:messageId  CommunicationGroupsController.edit':                    EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/messages/:messageId  CommunicationGroupsController.remove':                 EVERY_ROLE,
  'PUT /api/v1/communication-groups/:id/messages/:messageId/pin  CommunicationGroupsController.pin':                   EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/messages/:messageId/pin  CommunicationGroupsController.unpin':              EVERY_ROLE,
  'PUT /api/v1/communication-groups/:id/messages/:messageId/hidden  CommunicationGroupsController.hide':               EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/messages/:messageId/hidden  CommunicationGroupsController.unhide':          EVERY_ROLE,
  // Group chat (owner 2026-12-19): reactions, choice questions, a member's card; membership and the group role decide.
  'PUT /api/v1/communication-groups/:id/messages/:messageId/reactions/:type  CommunicationGroupsController.react':         EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/messages/:messageId/reactions/:type  CommunicationGroupsController.unreact':    EVERY_ROLE,
  'PUT /api/v1/communication-groups/:id/messages/:messageId/poll/vote  CommunicationGroupsController.vote':                EVERY_ROLE,
  'DELETE /api/v1/communication-groups/:id/messages/:messageId/poll/vote  CommunicationGroupsController.unvote':           EVERY_ROLE,
  'PATCH /api/v1/communication-groups/:id/messages/:messageId/poll  CommunicationGroupsController.editPoll':               EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/messages/:messageId/poll/close  CommunicationGroupsController.closePoll':         EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/messages/:messageId/poll/voters  CommunicationGroupsController.pollVoters':        EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/members/:userId/card  CommunicationGroupsController.memberCard':                   EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/messages/:messageId/report  CommunicationGroupsController.report':            EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/messages/:messageId/attachments/:attachmentId  CommunicationGroupsController.attachment': EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/attachments  CommunicationGroupsController.upload':                           EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/reports  CommunicationGroupsController.reports':                               EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/reports/:reportId/resolve  CommunicationGroupsController.resolve':            EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/emails  CommunicationGroupsController.emailHistory':                           EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/emails  CommunicationGroupsController.sendEmail':                             EVERY_ROLE,
  'GET /api/v1/communication-groups/:id/emails/:emailId  CommunicationGroupsController.emailDetail':                   EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/emails/:emailId/retry  CommunicationGroupsController.retryEmail':             EVERY_ROLE,
  'POST /api/v1/communication-groups/:id/email-attachments  CommunicationGroupsController.uploadEmailAttachment':      EVERY_ROLE,
  'POST /api/v1/school/camp-invitations/remind  SchoolCampInvitationsController.remind':                         TEACHERS_ONLY,
  // Competitions (owner 2026-12-08). Public form, notice, bank list, school facts and check: @Public (rate-limited; the check
  // shows only status and date). competitions.registrations.view: Administrators, Super Admins, Head Coaches, ROF Staff
  // (of the baseline callers: ADMIN); .manage: Administrators and Super Admins. competitions.resources.view: every role;
  // .manage: Administrators, Super Admins, Head Coaches, ROF Staff (of the baseline callers: ADMIN).
  'GET /api/v1/competitions/editions/current  CompetitionsPublicController.currentEdition':                            PUBLIC,
  'GET /api/v1/competitions/banks  CompetitionsPublicController.banks':                                                PUBLIC,
  'GET /api/v1/competitions/schools/:id/facts  CompetitionsPublicController.schoolFacts':                              PUBLIC,
  'GET /api/v1/competitions/registrations/check  CompetitionsPublicController.check':                                  PUBLIC,
  'GET /api/v1/competitions/registrations/registered-schools  CompetitionsPublicController.registeredSchools':          PUBLIC,
  'POST /api/v1/competitions/registrations  CompetitionsPublicController.register':                                    PUBLIC,
  // Public competition resources (owner 2026-12-08): published resources and their current question papers, for anyone (rate-limited); marking guides need a sign-in.
  'GET /api/v1/competitions/public/resources  CompetitionPublicResourcesController.list':                              PUBLIC,
  'GET /api/v1/competitions/public/resources/filters  CompetitionPublicResourcesController.filters':                   PUBLIC,
  'GET /api/v1/competitions/public/resources/:id/question-paper  CompetitionPublicResourcesController.questionPaper':   PUBLIC,
  'GET /api/v1/admin/competitions/editions  AdminCompetitionRegistrationsController.editions':                         ADMINISTRATORS,
  'POST /api/v1/admin/competitions/editions  AdminCompetitionRegistrationsController.createEdition':                   ADMINISTRATORS,
  'PATCH /api/v1/admin/competitions/editions/:id  AdminCompetitionRegistrationsController.updateEdition':              ADMINISTRATORS,
  'GET /api/v1/admin/competitions/registrations  AdminCompetitionRegistrationsController.list':                        ADMINISTRATORS,
  'GET /api/v1/admin/competitions/registrations/stats  AdminCompetitionRegistrationsController.stats':                 ADMINISTRATORS,
  'GET /api/v1/admin/competitions/registrations/export  AdminCompetitionRegistrationsController.export':               ADMINISTRATORS,
  'GET /api/v1/admin/competitions/registrations/:id  AdminCompetitionRegistrationsController.detail':                  ADMINISTRATORS,
  'POST /api/v1/admin/competitions/registrations/:id/status  AdminCompetitionRegistrationsController.changeStatus':    ADMINISTRATORS,
  'PATCH /api/v1/admin/competitions/registrations/:id  AdminCompetitionRegistrationsController.correct':               ADMINISTRATORS,
  'POST /api/v1/admin/competitions/registrations/:id/link-school  AdminCompetitionRegistrationsController.linkSchool': ADMINISTRATORS,
  'POST /api/v1/admin/competitions/registrations/:id/remove  AdminCompetitionRegistrationsController.remove': ADMINISTRATORS,
  // Predefined e-mails (owner 2026-12-09): managed with email.bulkSend; sent with emails.sendPredefined (Administrators by default,
  // other roles only by an individual grant, which this role-level table does not see).
  'GET /api/v1/admin/predefined-emails  AdminPredefinedEmailsController.list': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails  AdminPredefinedEmailsController.create': ADMINISTRATORS,
  'GET /api/v1/admin/predefined-emails/senders  AdminPredefinedEmailsController.senders': ADMINISTRATORS,
  'GET /api/v1/admin/predefined-emails/sender-candidates  AdminPredefinedEmailsController.senderCandidates': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails/senders  AdminPredefinedEmailsController.grantSender': ADMINISTRATORS,
  'DELETE /api/v1/admin/predefined-emails/senders/:overrideId  AdminPredefinedEmailsController.revokeSender': ADMINISTRATORS,
  'PATCH /api/v1/admin/predefined-emails/:id  AdminPredefinedEmailsController.update': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails/:id/attachments  AdminPredefinedEmailsController.addAttachment': ADMINISTRATORS,
  'DELETE /api/v1/admin/predefined-emails/:id/attachments/:attachmentId  AdminPredefinedEmailsController.removeAttachment': ADMINISTRATORS,
  'GET /api/v1/predefined-emails  PredefinedEmailsController.list': ADMINISTRATORS,
  'POST /api/v1/predefined-emails/preview  PredefinedEmailsController.preview': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/schools  PredefinedEmailsController.schools': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/schools/:schoolId/addresses  PredefinedEmailsController.schoolAddresses': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/people  PredefinedEmailsController.people': ADMINISTRATORS,
  'POST /api/v1/predefined-emails/attachments  PredefinedEmailsController.uploadExtra': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/sendings  PredefinedEmailsController.sendings': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/sendings/:id  PredefinedEmailsController.sending': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/:id/attachments/:attachmentId  PredefinedEmailsController.attachment': ADMINISTRATORS,
  'POST /api/v1/predefined-emails/:id/send  PredefinedEmailsController.send': ADMINISTRATORS,
  // E-mail groups (owner 2026-12-09): who may e-mail groups (email.bulkSend); the groups (emails.sendToGroups).
  'GET /api/v1/admin/predefined-emails/group-senders  AdminPredefinedEmailsController.groupSenders': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails/group-senders  AdminPredefinedEmailsController.grantGroupSender': ADMINISTRATORS,
  'DELETE /api/v1/admin/predefined-emails/group-senders/:overrideId  AdminPredefinedEmailsController.revokeGroupSender': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/groups  PredefinedEmailsController.groups': ADMINISTRATORS,
  'GET /api/v1/predefined-emails/groups/:key/addresses  PredefinedEmailsController.group': ADMINISTRATORS,
  // The signature of every predefined e-mail (owner 2026-12-09; email.bulkSend).
  'GET /api/v1/admin/predefined-emails/signature  AdminPredefinedEmailsController.signature': ADMINISTRATORS,
  'PUT /api/v1/admin/predefined-emails/signature  AdminPredefinedEmailsController.setSignature': ADMINISTRATORS,
  // Custom e-mail groups (owner 2026-12-09; email.bulkSend).
  'GET /api/v1/admin/predefined-emails/custom-groups  AdminPredefinedEmailsController.customGroups': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails/custom-groups  AdminPredefinedEmailsController.createCustomGroup': ADMINISTRATORS,
  'PATCH /api/v1/admin/predefined-emails/custom-groups/:id  AdminPredefinedEmailsController.updateCustomGroup': ADMINISTRATORS,
  'DELETE /api/v1/admin/predefined-emails/custom-groups/:id  AdminPredefinedEmailsController.deleteCustomGroup': ADMINISTRATORS,
  'GET /api/v1/admin/predefined-emails/custom-groups/:id/members  AdminPredefinedEmailsController.customGroupMembers': ADMINISTRATORS,
  'POST /api/v1/admin/predefined-emails/custom-groups/:id/members  AdminPredefinedEmailsController.addCustomGroupMembers': ADMINISTRATORS,
  'DELETE /api/v1/admin/predefined-emails/custom-groups/:id/members/:memberId  AdminPredefinedEmailsController.removeCustomGroupMember': ADMINISTRATORS,
  'GET /api/v1/admin/predefined-emails/accounts  AdminPredefinedEmailsController.accounts': ADMINISTRATORS,
  'GET /api/v1/competitions/resources  CompetitionResourcesController.list':                                           EVERY_ROLE,
  'GET /api/v1/competitions/resources/filters  CompetitionResourcesController.filters':                                EVERY_ROLE,
  'GET /api/v1/competitions/resources/:id/question-paper  CompetitionResourcesController.questionPaper':               EVERY_ROLE,
  'GET /api/v1/competitions/resources/:id/marking-guide  CompetitionResourcesController.markingGuide':                 EVERY_ROLE,
  'GET /api/v1/admin/competitions/resources  AdminCompetitionResourcesController.list':                                ADMINISTRATORS,
  'POST /api/v1/admin/competitions/resources  AdminCompetitionResourcesController.create':                             ADMINISTRATORS,
  'GET /api/v1/admin/competitions/resources/:id  AdminCompetitionResourcesController.get':                             ADMINISTRATORS,
  'PATCH /api/v1/admin/competitions/resources/:id  AdminCompetitionResourcesController.update':                        ADMINISTRATORS,
  'PUT /api/v1/admin/competitions/resources/:id/question-paper  AdminCompetitionResourcesController.replaceQuestionPaper': ADMINISTRATORS,
  'PUT /api/v1/admin/competitions/resources/:id/marking-guide  AdminCompetitionResourcesController.replaceMarkingGuide': ADMINISTRATORS,
  'DELETE /api/v1/admin/competitions/resources/:id/marking-guide  AdminCompetitionResourcesController.removeMarkingGuide': ADMINISTRATORS,
  'POST /api/v1/admin/competitions/resources/:id/publish  AdminCompetitionResourcesController.publish':                ADMINISTRATORS,
  'POST /api/v1/admin/competitions/resources/:id/unpublish  AdminCompetitionResourcesController.unpublish':            ADMINISTRATORS,
  'POST /api/v1/admin/competitions/resources/:id/archive  AdminCompetitionResourcesController.archive':                ADMINISTRATORS,
  'POST /api/v1/admin/competitions/resources/:id/restore  AdminCompetitionResourcesController.restore':                ADMINISTRATORS,
  'GET /api/v1/admin/competitions/resources/:id/question-paper  AdminCompetitionResourcesController.questionPaper':    ADMINISTRATORS,
  'GET /api/v1/admin/competitions/resources/:id/marking-guide  AdminCompetitionResourcesController.markingGuide':      ADMINISTRATORS,
  'GET /api/v1/admin/competitions/resources/:id/versions/:versionId/file  AdminCompetitionResourcesController.versionFile': ADMINISTRATORS,
  // Newsletters (owner 2026-12-10): drafts, for the Super Administrator only (@Roles('SUPER_ADMIN') on the controller).
  'GET /api/v1/admin/newsletters  NewslettersController.list':                       SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/newsletters  NewslettersController.create':                    SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/newsletters/:id  NewslettersController.get':                    SUPER_ADMIN_ONLY,
  'PUT /api/v1/admin/newsletters/:id  NewslettersController.update':                 SUPER_ADMIN_ONLY,
  'DELETE /api/v1/admin/newsletters/:id  NewslettersController.remove':              SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/newsletters/:id/preview  NewslettersController.preview':       SUPER_ADMIN_ONLY,
  'POST /api/v1/admin/newsletters/:id/images  NewslettersController.addImage':       SUPER_ADMIN_ONLY,
  'GET /api/v1/admin/newsletters/:id/images/:fileId  NewslettersController.image':   SUPER_ADMIN_ONLY,
  // The public December Camp list (owner 2026-12-22): no sign-in.
  'GET /api/v1/public/camp-list  PublicCampListController.list':                     PUBLIC,
  'GET /api/v1/public/camp-list/pictures/:id  PublicCampListController.picture':     PUBLIC,
  // The Gallery (owner 2027-01-02): the photos and their images for everyone; Administrators manage them (settings.manage).
  'GET /api/v1/public/gallery  PublicGalleryController.list':                         PUBLIC,
  'GET /api/v1/public/gallery/:id/photo  PublicGalleryController.photo':              PUBLIC,
  'GET /api/v1/admin/gallery  AdminGalleryController.list':                           ADMINISTRATORS,
  'POST /api/v1/admin/gallery  AdminGalleryController.add':                           ADMINISTRATORS,
  'PATCH /api/v1/admin/gallery/:id  AdminGalleryController.update':                   ADMINISTRATORS,
  'DELETE /api/v1/admin/gallery/:id  AdminGalleryController.remove':                  ADMINISTRATORS,
};
