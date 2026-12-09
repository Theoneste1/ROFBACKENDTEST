import { describe, expect, it } from 'vitest';

import { inline, isEmailAddress, parseBody, plainInline, renderPredefinedEmail } from './predefined-email-format.js';

const BRAND = { organization: 'Rwanda Olympiad Foundation', appUrl: 'https://lms.rwandaolympiadfoundation.org', contactEmail: 'info@rwandaolympiadfoundation.org' };

describe('predefined e-mail format (owner 2026-12-09)', () => {
  it('parses headings, paragraphs, lists, tables, notes and separators', () => {
    const blocks = parseBody([
      '# Title', '', 'First line', 'second line', '', '## Section', '- a', '- b', '1. one', '2. two',
      '| Date | Event |', '|---|---|', '| 15 January 2027 | Round 1 |', '---', '> Watch the video', '### Small',
    ].join('\n'));
    expect(blocks.map((b) => b.kind)).toEqual(['h1', 'p', 'h2', 'ul', 'ol', 'table', 'hr', 'note', 'h3']);
    expect(blocks[1]).toEqual({ kind: 'p', text: 'First line\nsecond line' });
    expect(blocks[5]).toEqual({ kind: 'table', rows: [['Date', 'Event'], ['15 January 2027', 'Round 1']] });
  });

  it('escapes everything typed: no HTML from the body reaches the e-mail', () => {
    const html = renderPredefinedEmail('S <b>', '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>', BRAND).html;
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<title>S &lt;b&gt;</title>');
  });

  it('makes https, mailto and [text](url) links only; javascript: stays text', () => {
    expect(inline('See https://example.org/a?x=1&y=2.')).toBe(
      'See <a href="https://example.org/a?x=1&amp;y=2" target="_blank" style="color:#00428C;text-decoration:underline;word-break:break-word">https://example.org/a?x=1&amp;y=2</a>.',
    );
    expect(inline('Write to obed@aims.ac.rw')).toContain('href="mailto:obed@aims.ac.rw"');
    expect(inline('[Register](https://lms.rwandaolympiadfoundation.org/competitions/register)')).toContain('>Register</a>');
    expect(inline('[x](javascript:alert(1))')).not.toContain('<a');
    expect(inline('**bold** and *italic*')).toBe('<strong>bold</strong> and <em>italic</em>');
  });

  it('has the letterhead (logo, name, address) and a plain-text version', () => {
    const r = renderPredefinedEmail('ROC 2027 Q&A', '# Q&A\n\nHello **all**.\n\n| A | B |\n|---|---|\n| 1 | 2 |', BRAND);
    expect(r.html).toContain('https://lms.rwandaolympiadfoundation.org/logo.png');
    expect(r.html).toContain('17 KN 16 Ave, Kigali, Nyarugenge District');
    expect(r.html).toContain('P.O. Box 7150 | Kigali, Rwanda');
    expect(r.html).toContain('<h1');
    expect(r.html).toContain('<th');
    expect(r.text).toContain('Nyarugenge Sector, Kiyovu Cell');
    expect(r.text).toContain('Hello all.');
    expect(r.text).toContain('A | B\n1 | 2');
    expect(plainInline('[Register](https://x.org)')).toBe('Register (https://x.org)');
  });

  it('checks e-mail addresses', () => {
    for (const ok of ['a@b.rw', 'obed.nsanzimfura@aims.ac.rw', 'x+y@school.org']) expect(isEmailAddress(ok)).toBe(true);
    for (const bad of ['', 'a@b', 'a b@c.rw', '<a@b.rw>', 'a@b.c', 'a@@b.rw']) expect(isEmailAddress(bad)).toBe(false);
  });
});
