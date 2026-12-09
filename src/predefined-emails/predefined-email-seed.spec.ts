/**
 * The ROC 2027 Q&A the migration creates (owner 2026-12-09): the facts the owner verified, pinned so that an edit of
 * the migration cannot change a date, a place, a link or a contact by accident. (Administrators edit the e-mail in the
 * LMS afterwards; this only guards what the migration writes.)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseBody } from './predefined-email-format.js';

const SQL = readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '20270126000000_predefined_emails', 'migration.sql'), 'utf8');
const body = SQL.slice(SQL.indexOf('$qa$') + 4, SQL.lastIndexOf('$qa$'));

describe('the ROC 2027 Q&A created by the migration', () => {
  it('has the rounds the owner gave: Round 1 at school, Round 2 online, Round 3 on 14 May 2027 at the centres', () => {
    const tables = parseBody(body).filter((b): b is { kind: 'table'; rows: string[][] } => b.kind === 'table');
    const rounds = tables.find((t) => t.rows[0].join('|') === 'Date|Event|Format|Place');
    expect(rounds?.rows.slice(1)).toEqual([
      ['15 January 2027', 'ROC Round 1', 'Multiple choice questions', 'School'],
      ['12 February 2027', 'ROC Round 2', 'Multiple choice questions', 'Online'],
      ['14 May 2027', 'ROC Round 3', 'Open questions', '2 centres in each province'],
    ]);
    expect(body).not.toContain('21 May');
    expect(body).not.toMatch(/Rounds 1 and 2 are at the school/);
  });

  it('keeps every other verified fact: levels, links, contacts, 18 questions', () => {
    for (const fact of [
      'All P4, P5, P6', 'All S1, S2, S3', 'S4, S5, L3, L4: all possible combinations, trades, all TVETs, TTC',
      'https://lms.rwandaolympiadfoundation.org/competitions/register', 'https://www.youtube.com/watch?v=FGxl0inSFE8&t=512s',
      'https://www.youtube.com/watch?v=keymoaydpe0&t=2s', 'https://chat.whatsapp.com/EGRFTuL9AnAIWlZlbu82VI', 'https://t.me/+zjK4A3JMOhc5MTI8',
      '+250 780 850 611', 'obed.nsanzimfura@aims.ac.rw', '+250 780 215 438', 'CompetitionGradingBot',
    ]) expect(body).toContain(fact);
    expect(parseBody(body).filter((b) => b.kind === 'h2')).toHaveLength(18);
  });
});
