import { describe, expect, it } from 'vitest';
import { DecisionEvents, decisionEmail, decisionInApp } from '../decision-notifications/decision-content.js';
import { reportPathFor } from './custom-reports.service.js';

/** Owner 2027-01-01: "when I share, the people should get an email about it". */
describe('report.shared', () => {
  const payload = { activated: true, reportId: 'r1', reportName: "December Camp 2026: campers' final marks", sharedBy: 'ROF Administration', access: 'DOWNLOAD' as const, path: '/admin/custom-reports/r1' };

  it('an e-mail naming the report, who shared it and what the person may do, with a button to it', () => {
    const mail = decisionEmail(DecisionEvents.ReportShared, 'Aline', payload, 'https://lms.example.org/');
    expect(mail.subject).toBe("A report was shared with you: December Camp 2026: campers' final marks");
    expect(mail.body).toContain('ROF Administration shared the report');
    expect(mail.body).toContain('download it (CSV, Excel or PDF)');
    expect(mail.action).toEqual({ label: 'Open the report', url: 'https://lms.example.org/admin/custom-reports/r1' });
    expect(decisionEmail(DecisionEvents.ReportShared, 'Aline', { ...payload, activated: false }, 'https://lms.example.org').action).toBeUndefined();
  });

  it('an in-app notice opening the report', () => {
    expect(decisionInApp(DecisionEvents.ReportShared, payload)).toMatchObject({ title: 'A report was shared with you', link: '/admin/custom-reports/r1' });
  });

  it('each portal opens its own report page', () => {
    expect(reportPathFor('ADMIN', 'r1')).toBe('/admin/custom-reports/r1');
    expect(reportPathFor('SUPER_ADMIN', 'r1')).toBe('/admin/custom-reports/r1');
    expect(reportPathFor('TEACHER', 'r1')).toBe('/teacher/reports/r1');
    expect(reportPathFor('MENTOR', 'r1')).toBe('/mentor/reports/r1');
    expect(reportPathFor('HEAD_COACH', 'r1')).toBe('/mentor/reports/r1');
  });
});
