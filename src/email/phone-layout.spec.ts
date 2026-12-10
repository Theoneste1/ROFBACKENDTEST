/**
 * Phone layout of every HTML e-mail (owner 2026-12-10): mail apps are asked not to enlarge text, phones get slightly
 * smaller text and margins, and nothing else changes — the words, the plain-text version and the desktop sizes are
 * exactly what they were.
 */
import { describe, expect, it } from 'vitest';

import { renderPredefinedEmail } from '../predefined-emails/predefined-email-format.js';
import { BODY_TEXT_ADJUST, PHONE, PHONE_STYLE } from './phone-layout.js';
import { renderEmail } from './templates.js';

const BRAND = { organization: 'Rwanda Olympiad Foundation', appUrl: 'https://lms.rwandaolympiadfoundation.org', contactEmail: 'info@rwandaolympiadfoundation.org' };
const BODY = '# ROC 2027 Q&A\n\nHello **all**.\n\n## Dates\n\n### Round 1\n\n- one\n- two\n\n> Keep this e-mail.\n\n| Round | Date |\n|---|---|\n| 3 | 14 May 2027 |';

/** The HTML without the phone additions: the class names, the <style> block and the body's text-size rule. */
const withoutPhone = (html: string) => html.replace(`${PHONE_STYLE}\n`, '').replace(/ class="rof-[a-z0-9]+"/g, '').replace(`;${BODY_TEXT_ADJUST}`, '');

describe('phone layout of e-mails (owner 2026-12-10)', () => {
  it('the style block: no automatic enlargement; smaller text and margins only up to 600 px, overriding the inline sizes', () => {
    expect(PHONE_STYLE).toMatch(/text-size-adjust:100%/);
    const media = PHONE_STYLE.slice(PHONE_STYLE.indexOf('@media'));
    expect(media).toMatch(/^@media only screen and \(max-width:600px\)\{/);
    expect(media).toContain(`.${PHONE.text}{font-size:14px !important`);
    expect(media).toContain(`.${PHONE.pad}{padding-left:16px !important;padding-right:16px !important}`);
    // Every phone rule outside the text-size line is inside the media query (desktop untouched).
    expect(PHONE_STYLE.slice(0, PHONE_STYLE.indexOf('@media'))).not.toContain('font-size');
  });

  it('predefined e-mails carry it on every kind of block, the letterhead and the signature', () => {
    const { html } = renderPredefinedEmail('S', BODY, BRAND, 'Kind regards,\nThe team');
    expect(html).toContain(PHONE_STYLE);
    expect(html).toContain(`<body style="margin:0;padding:0;background:#E6EEF7;${BODY_TEXT_ADJUST}">`);
    for (const c of Object.values(PHONE).filter((c) => c !== PHONE.button)) expect(html).toContain(`class="${c}"`);
    expect(html).toMatch(/<div class="rof-text" style="margin:22px 0 6px;[^"]*">Kind regards,<br>The team<\/div>/);
  });

  it('notification e-mails carry it on the heading, text, button and card sections', () => {
    const { html } = renderEmail({ firstName: 'Jeanne', heading: 'Reset your password', body: 'Line one.\n\nLine two.', action: { label: 'Reset', url: 'https://x.rw/r' } }, BRAND);
    expect(html).toContain(PHONE_STYLE);
    expect(html).toContain(BODY_TEXT_ADJUST);
    for (const c of [PHONE.outer, PHONE.pad, PHONE.h1, PHONE.text, PHONE.button]) expect(html).toContain(`class="${c}"`);
    expect(html.match(/class="rof-text"/g)).toHaveLength(3);   // greeting + two paragraphs
  });

  it('layout only: without the phone additions the HTML is unchanged, inline (desktop) sizes stay, the words are the same', () => {
    const { html } = renderPredefinedEmail('S', BODY, BRAND, 'Kind regards');
    const desktop = withoutPhone(html);
    expect(desktop).not.toContain('rof-');
    expect(desktop).not.toContain('<style>');
    for (const size of ['font-size:22px', 'font-size:17px', 'font-size:15px', 'font-size:14px', 'font-size:13px', 'font-size:12px']) expect(desktop).toContain(size);
    const words = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    expect(words(html)).toBe(words(desktop));
    expect(words(html)).toContain('ROC 2027 Q&amp;A Hello all . Dates Round 1 one two Keep this e-mail. Round Date 3 14 May 2027 Kind regards');
  });
});
