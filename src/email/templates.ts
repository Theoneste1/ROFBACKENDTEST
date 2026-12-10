/**
 * E-mail templates: every message is rendered twice, as plain text and as a
 * branded, responsive HTML page (table layout and inline styles, which is
 * what e-mail clients support).
 *
 * All values are escaped before they go into the HTML; links are only
 * allowed for http(s) URLs.
 */

import { BODY_TEXT_ADJUST, PHONE, PHONE_STYLE } from './phone-layout.js';

export interface EmailAction {
  /** Button text, e.g. "Reset password". */
  label: string;
  /** Absolute http(s) URL. */
  url:   string;
}

export interface EmailContent {
  /** First name for "Hello Jeanne,"; omitted → "Hello,". */
  firstName?:  string | null;
  /** The whole greeting line instead, e.g. "Dear Jeanne," (decision notifications). */
  greeting?:   string;
  /** Large title at the top of the card; also used as the preview text. */
  heading?:    string;
  /** Main text. Blank lines separate paragraphs. */
  body:        string;
  /** Call-to-action button. */
  action?:     EmailAction;
  /** Small print under the button (link validity, "ignore if not you"). */
  note?:       string;
  /** News subscribers (2026-11-23): this recipient's unsubscribe page, shown in the footer of every subscriber e-mail. */
  unsubscribeUrl?: string | null;
}

export interface EmailBrand {
  /** Organisation shown in the header and footer. */
  organization: string;
  /** Contact address in the footer. */
  contactEmail: string | null;
  /** Frontend URL (logo and footer link); only used when it is public https. */
  appUrl:       string | null;
}

export interface RenderedEmail {
  text: string;
  html: string;
}

export const ORGANIZATION = 'Rwanda Olympiad Foundation';

/** Footer line of every e-mail to a news subscriber, before the unsubscribe link. */
export const SUBSCRIBED_BECAUSE = 'You receive this e-mail because you subscribed to Rwanda Olympiad Foundation news.';

// The website's colours (owner 2026-11-22): the ROF logo blue #00428C and its shades (frontend globals.css: brand,
// brand-deep, brand-light), so e-mails look like the site.
const NAVY   = '#00428C';   // header band, headings, the organisation's name
const ACCENT = '#00428C';   // the button and the links
const MUTED  = '#5B6577';
const BG     = '#E6EEF7';   // brand-light

export function renderEmail(content: EmailContent, brand: EmailBrand): RenderedEmail {
  return { text: renderText(content, brand), html: renderHtml(content, brand) };
}

// ─── Plain text ──────────────────────────────────────────────────────────────

function renderText(c: EmailContent, b: EmailBrand): string {
  const lines = [greetingOf(c), '', c.body.trim()];
  if (c.action) lines.push('', `${c.action.label}: ${c.action.url}`);
  if (c.note) lines.push('', c.note);
  lines.push('', '—', b.organization);
  if (b.contactEmail) lines.push(`Questions? ${b.contactEmail}`);
  if (c.unsubscribeUrl) lines.push('', `${SUBSCRIBED_BECAUSE} Unsubscribe: ${c.unsubscribeUrl}`);
  return lines.join('\n');
}

// ─── HTML ────────────────────────────────────────────────────────────────────

function renderHtml(c: EmailContent, b: EmailBrand): string {
  const font = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const publicUrl = b.appUrl && /^https:\/\//i.test(b.appUrl) ? b.appUrl.replace(/\/$/, '') : null;
  const preview = c.heading ?? c.body.split('\n')[0];

  const header = publicUrl
    ? `<img src="${attr(`${publicUrl}/logo.png`)}" width="44" height="44" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:12px">` +
      `<span style="vertical-align:middle;color:#ffffff;font-size:17px;font-weight:600;${font}">${esc(b.organization)}</span>`
    : `<span style="color:#ffffff;font-size:17px;font-weight:600;${font}">${esc(b.organization)}</span>`;

  const paragraphs = c.body.trim().split(/\n\s*\n/).map((p) =>
    `<p class="${PHONE.text}" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1F2937;${font}">${esc(p).replace(/\n/g, '<br>')}</p>`,
  ).join('');

  const action = c.action && isHttpUrl(c.action.url)
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr>
         <td style="border-radius:8px;background:${ACCENT}">
           <a class="${PHONE.button}" href="${attr(c.action.url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;${font}">${esc(c.action.label)}</a>
         </td></tr></table>
       <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:${MUTED};${font}">If the button does not work, copy this link into your browser:<br>
         <a href="${attr(c.action.url)}" target="_blank" style="color:${ACCENT};word-break:break-all">${esc(c.action.url)}</a></p>`
    : '';

  const note = c.note
    ? `<p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:${MUTED};${font}">${esc(c.note)}</p>`
    : '';

  const footerLines = [
    `<strong style="color:${NAVY}">${esc(b.organization)}</strong>`,
    b.contactEmail ? `Questions? Write to <a href="mailto:${attr(b.contactEmail)}" style="color:${ACCENT}">${esc(b.contactEmail)}</a>` : '',
    publicUrl ? `<a href="${attr(publicUrl)}" style="color:${ACCENT}">${esc(publicUrl.replace(/^https:\/\//, ''))}</a>` : '',
    c.unsubscribeUrl && isHttpUrl(c.unsubscribeUrl)
      ? `<span style="display:inline-block;margin-top:8px">${esc(SUBSCRIBED_BECAUSE)} <a href="${attr(c.unsubscribeUrl)}" style="color:${ACCENT}">Unsubscribe</a></span>`
      : '',
  ].filter(Boolean).join('<br>');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(c.heading ?? b.organization)}</title>
${PHONE_STYLE}
</head>
<body style="margin:0;padding:0;background:${BG};${BODY_TEXT_ADJUST}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BG}">
  <tr><td class="${PHONE.outer}" align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">
      <tr><td class="${PHONE.pad}" style="background:${NAVY};padding:20px 28px;border-radius:12px 12px 0 0">${header}</td></tr>
      <tr><td class="${PHONE.pad}" style="background:#ffffff;padding:32px 28px 24px">
        ${c.heading ? `<h1 class="${PHONE.h1}" style="margin:0 0 20px;font-size:22px;line-height:1.3;color:${NAVY};${font}">${esc(c.heading)}</h1>` : ''}
        <p class="${PHONE.text}" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1F2937;${font}">${esc(greetingOf(c))}</p>
        ${paragraphs}
        ${action}
        ${note}
      </td></tr>
      <tr><td class="${PHONE.pad}" style="background:#F8FAFC;padding:20px 28px;border-radius:0 0 12px 12px;border-top:1px solid #E2E8F0;font-size:13px;line-height:1.6;color:${MUTED};${font}">
        ${footerLines}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function greetingOf(c: EmailContent): string {
  if (c.greeting) return c.greeting;
  return c.firstName ? `Hello ${c.firstName},` : 'Hello,';
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const attr = esc;

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
