import { HEADERS_METADATA } from '@nestjs/common/constants.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator.js';

describe('AppController', () => {
  const controller = new AppController(new AppService({ get: () => undefined } as never));

  it('getInfo returns the API description (legacy fields unchanged) with its capabilities', () => {
    expect(controller.getInfo()).toEqual({
      name:    'ROF LMS API',
      version: '1.0.0',
      docs:    '/api/docs',
      health:  '/health',
      capabilities: {
        schemaVersion: 1,
        roles: ['STUDENT', 'TEACHER', 'MENTOR', 'HEAD_COACH', 'ROF_STAFF', 'ADMIN', 'SUPER_ADMIN'],
        features: ['academicYearActivation', 'accountStates', 'adminActivateNow', 'adminDivisions', 'applicationDetails', 'applicationPictureReview', 'bankingDetails', 'bulkOperationsGeneric', 'bulkUserOperations', 'campInvitations', 'campManagement', 'coachApplicationDetails', 'coachOlympiadInterests', 'coachProgrammeAccess', 'communicationGroups', 'competitionPublicResources', 'competitions', 'countries', 'customReports', 'dateOfBirthCorrection', 'formAvailability', 'formEmailVerification', 'gallery', 'genderStep', 'groupChat', 'homeLocationRules', 'managedBanks', 'newsletters', 'notificationDeliveries', 'olympiadInterestOther', 'olympiadLevels', 'permissionScopes', 'predefinedEmails', 'primaryTeacher', 'profilePictures', 'publicCampList', 'registrationAvatar', 'registrationData', 'registrationGender', 'reportExportFilters', 'reviewQueueFilters', 'schoolAdministration', 'schoolAffiliations', 'schoolCodeAtRegistration', 'schoolDirectorySync', 'schoolListFilters', 'schoolReferenceRequired', 'schoolsTable', 'sessionIdleTimeout', 'sidebarVisibility', 'studentAssignmentFilters', 'studentCampInvitations', 'studentDateOfBirthStep', 'studentOlympiadInterests', 'studentOverview', 'studentRegistrationDetails', 'subscribers', 'tableLayouts', 'teacherAssignedTestStudents', 'teacherStudentAccess', 'teacherUnlistedSchoolDetails', 'testManagement', 'testMarking', 'testResults', 'testSubmissionLock', 'testSubmissions', 'viewAs'],
      },
    });
  });

  it('getInfo delegates to AppService', () => {
    const service = { getInfo: vi.fn().mockReturnValue({ name: 'x' }) };
    const c = new AppController(service as unknown as AppService);
    expect(c.getInfo()).toEqual({ name: 'x' });
    expect(service.getInfo).toHaveBeenCalledOnce();
  });

  it('getInfo is public', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, AppController.prototype.getInfo)).toBe(true);
  });

  it('getInfo sends exactly one response header of its own: Cache-Control: no-store', () => {
    expect(Reflect.getMetadata(HEADERS_METADATA, AppController.prototype.getInfo)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
  });
});
