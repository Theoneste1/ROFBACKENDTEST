/**
 * Predefined e-mails (owner 2026-12-09): the body Administrators type, with simple marks, becomes an e-mail laid out
 * under the ROF letterhead (the same head as the foundation's documents: the logo and name on the left, the address on
 * the right) and a plain-text version. Pure; tested in predefined-email-format.spec.ts.
 *
 * Marks (one per line start): `# Title`, `## Section`, `### Small heading`, `- bullet`, `1. numbered`, `| a | b |`
 * table rows (first row = header; `|---|` lines ignored), `---` separator, `> note`. Inline: `**bold**`, `*italic*`,
 * `[text](https://…)`, bare https:// links and e-mail addresses become links. A blank line starts a new paragraph.
 * Everything typed is escaped: no HTML from the body ever reaches the e-mail.
 */

import { BODY_TEXT_ADJUST, PHONE, PHONE_STYLE } from '../email/phone-layout.js';

export const LETTERHEAD_ADDRESS = ['17 KN 16 Ave, Kigali, Nyarugenge District', 'Nyarugenge Sector, Kiyovu Cell', 'P.O. Box 7150 | Kigali, Rwanda'] as const;

const NAVY = '#00428C';
const INK = '#1F2937';
const MUTED = '#5B6577';
const LINE = '#D6DEEA';
const FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

export interface LetterheadBrand {
  organization: string;
  /** The public site (https://…): the logo is <site>/logo.png; null: the name only. */
  appUrl: string | null;
  contactEmail: string | null;
}

type Block =
  | { kind: 'h1' | 'h2' | 'h3' | 'p' | 'note'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hr' };

/** The body split into blocks (headings, paragraphs, lists, tables, notes, separators). */
export function parseBody(body: string): Block[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', text: para.join('\n') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ kind: (['h1', 'h2', 'h3'] as const)[h[1].length - 1], text: h[2].trim() }); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flush(); blocks.push({ kind: 'hr' }); continue; }
    if (line.startsWith('|')) {
      flush();
      const rows: string[][] = [];
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) {
        const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) continue;   // |---|---|
        rows.push(cells);
      }
      i--;
      if (rows.length) blocks.push({ kind: 'table', rows });
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const kind = bullet ? 'ul' : 'ol';
      const re = bullet ? /^[-*•]\s+(.*)$/ : /^\d+[.)]\s+(.*)$/;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = re.exec(lines[i].trim());
        if (!m) break;
        items.push(m[1].trim());
      }
      i--;
      blocks.push({ kind, items });
      continue;
    }
    if (line.startsWith('>')) {
      flush();
      const note: string[] = [];
      for (; i < lines.length && lines[i].trim().startsWith('>'); i++) note.push(lines[i].trim().replace(/^>\s?/, ''));
      i--;
      blocks.push({ kind: 'note', text: note.join('\n') });
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

export function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const LINK = `color:${NAVY};text-decoration:underline;word-break:break-word`;

/**
 * Inline marks on ESCAPED text: links first (kept out of the other marks with placeholders), then bold / italic.
 * Only http(s) and mailto links are made; anything else stays text.
 */
export function inline(text: string): string {
  const links: string[] = [];
  // Links are set aside behind a private-use character (never typed, never a mark) while bold / italic are applied.
  const keep = (html: string) => `\uE000${links.push(html) - 1}\uE000`;
  let s = esc(text);
  // [text](https://…)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t: string, u: string) => keep(`<a href="${u}" target="_blank" style="${LINK}">${t}</a>`));
  // bare links
  s = s.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u: string) => keep(`<a href="${u}" target="_blank" style="${LINK}">${u}</a>`));
  // e-mail addresses
  s = s.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m: string) => keep(`<a href="mailto:${m}" style="${LINK}">${m}</a>`));
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\uE000(\d+)\uE000/g, (_, n: string) => links[Number(n)]);
}

/** Inline marks removed, links kept as "text (url)": the plain-text version. */
export function plainInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2');
}

function blockHtml(b: Block): string {
  const p = `margin:0 0 14px;font-size:15px;line-height:1.6;color:${INK};${FONT}`;
  switch (b.kind) {
    case 'h1': return `<h1 class="${PHONE.h1}" style="margin:4px 0 16px;font-size:22px;line-height:1.3;color:${NAVY};text-align:center;${FONT}">${inline(b.text)}</h1>`;
    case 'h2': return `<h2 class="${PHONE.h2}" style="margin:22px 0 10px;font-size:17px;line-height:1.35;color:${NAVY};${FONT}">${inline(b.text)}</h2>`;
    case 'h3': return `<h3 class="${PHONE.h3}" style="margin:16px 0 8px;font-size:15px;line-height:1.4;color:${NAVY};${FONT}">${inline(b.text)}</h3>`;
    case 'p': return `<p class="${PHONE.text}" style="${p}">${inline(b.text).replace(/\n/g, '<br>')}</p>`;
    case 'note':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 16px"><tr>`
        + `<td class="${PHONE.cell}" style="border-left:4px solid ${NAVY};background:#EEF3FA;padding:10px 14px;font-size:14px;line-height:1.55;color:${INK};${FONT}">${inline(b.text).replace(/\n/g, '<br>')}</td></tr></table>`;
    case 'hr': return `<hr style="border:0;border-top:1px solid ${LINE};margin:20px 0">`;
    case 'ul':
    case 'ol': {
      const tag = b.kind;
      return `<${tag} class="${PHONE.text}" style="margin:0 0 14px;padding-left:22px;font-size:15px;line-height:1.6;color:${INK};${FONT}">`
        + b.items.map((it) => `<li style="margin:0 0 6px">${inline(it)}</li>`).join('') + `</${tag}>`;
    }
    case 'table': {
      const [head, ...rows] = b.rows;
      const width = Math.max(...b.rows.map((r) => r.length));
      const cell = (c: string, th: boolean) => th
        ? `<th class="${PHONE.head}" align="left" style="background:${NAVY};color:#ffffff;padding:8px 10px;font-size:13px;font-weight:600;border:1px solid ${NAVY};${FONT}">${inline(c)}</th>`
        : `<td class="${PHONE.cell}" style="padding:8px 10px;font-size:14px;line-height:1.45;color:${INK};border:1px solid ${LINE};vertical-align:top;${FONT}">${inline(c)}</td>`;
      const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:4px 0 18px">`
        + `<tr>${pad(head).map((c) => cell(c, true)).join('')}</tr>`
        + rows.map((r, i) => `<tr style="background:${i % 2 ? '#F6F9FD' : '#ffffff'}">${pad(r).map((c) => cell(c, false)).join('')}</tr>`).join('')
        + `</table>`;
    }
  }
}

function blockText(b: Block): string {
  switch (b.kind) {
    case 'h1': return plainInline(b.text).toUpperCase();
    case 'h2':
    case 'h3': return plainInline(b.text);
    case 'p': return plainInline(b.text);
    case 'note': return plainInline(b.text).split('\n').map((l) => `> ${l}`).join('\n');
    case 'hr': return '----------------------------------------';
    case 'ul': return b.items.map((it) => `- ${plainInline(it)}`).join('\n');
    case 'ol': return b.items.map((it, i) => `${i + 1}. ${plainInline(it)}`).join('\n');
    case 'table': return b.rows.map((r) => r.map(plainInline).join(' | ')).join('\n');
  }
}

/** The letterhead: logo and organisation on the left, the address on the right (like the foundation's documents). */
function letterhead(brand: LetterheadBrand): string {
  const site = brand.appUrl && /^https:\/\//i.test(brand.appUrl) ? brand.appUrl.replace(/\/$/, '') : null;
  const logo = site
    ? `<img src="${esc(`${site}/logo.png`)}" width="56" height="56" alt="" style="display:inline-block;vertical-align:middle;border:0;margin-right:10px">`
    : '';
  const name = brand.organization.toUpperCase().split(' ');
  const nameHtml = `<span style="display:inline-block;vertical-align:middle;color:${NAVY};font-size:13px;line-height:1.15;font-weight:800;letter-spacing:0.4px;${FONT}">`
    + name.map(esc).join('<br>') + '</span>';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>`
    + `<td valign="middle" style="padding:0">${logo}${nameHtml}</td>`
    + `<td class="${PHONE.small}" valign="middle" align="right" style="padding:0;font-size:12px;line-height:1.5;color:${INK};${FONT}">${LETTERHEAD_ADDRESS.map(esc).join('<br>')}</td>`
    + `</tr></table>`;
}

export interface RenderedPredefinedEmail { subject: string; html: string; text: string }

/** The e-mail recipients get: the letterhead, the body laid out, the signature (owner 2026-12-09: one for all
 * predefined e-mails, set by Administrators; plain lines, links and addresses clickable) and a short footer. */
export function renderPredefinedEmail(subject: string, body: string, brand: LetterheadBrand, signature?: string | null): RenderedPredefinedEmail {
  const blocks = parseBody(body);
  const sig = (signature ?? '').replace(/\r\n?/g, '\n').trim();
  const sigHtml = sig
    ? `<div class="${PHONE.text}" style="margin:22px 0 6px;padding-top:14px;border-top:1px solid ${LINE};font-size:15px;line-height:1.6;color:${INK};${FONT}">${sig.split('\n').map((l) => inline(l)).join('<br>')}</div>`
    : '';
  const site = brand.appUrl && /^https:\/\//i.test(brand.appUrl) ? brand.appUrl.replace(/\/$/, '') : null;
  const footer = [
    `<strong style="color:${NAVY}">${esc(brand.organization)}</strong>`,
    brand.contactEmail ? `Questions? Write to <a href="mailto:${esc(brand.contactEmail)}" style="color:${NAVY}">${esc(brand.contactEmail)}</a>` : '',
    site ? `<a href="${esc(site)}" style="color:${NAVY}">${esc(site.replace(/^https:\/\//, ''))}</a>` : '',
  ].filter(Boolean).join('<br>');
  const preview = blocks.find((b) => b.kind === 'p') as { text: string } | undefined;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(subject)}</title>
${PHONE_STYLE}
</head>
<body style="margin:0;padding:0;background:#E6EEF7;${BODY_TEXT_ADJUST}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(plainInline(preview?.text ?? subject).slice(0, 140))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#E6EEF7">
  <tr><td class="${PHONE.outer}" align="center" style="padding:24px 10px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:680px;background:#ffffff;border-radius:12px">
      <tr><td class="${PHONE.pad}" style="padding:24px 28px 16px;border-bottom:3px solid ${NAVY}">${letterhead(brand)}</td></tr>
      <tr><td class="${PHONE.pad}" style="padding:24px 28px 12px">${blocks.map(blockHtml).join('\n')}${sigHtml}</td></tr>
      <tr><td class="${PHONE.pad}" style="background:#F8FAFC;padding:18px 28px;border-radius:0 0 12px 12px;border-top:1px solid ${LINE};font-size:13px;line-height:1.6;color:${MUTED};${FONT}">${footer}</td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  const text = [
    brand.organization, ...LETTERHEAD_ADDRESS, '',
    blocks.map(blockText).join('\n\n'), '', ...(sig ? [sig.split('\n').map(plainInline).join('\n'), ''] : []),
    '--', brand.organization, ...(brand.contactEmail ? [`Questions? Write to ${brand.contactEmail}`] : []), ...(site ? [site] : []),
  ].join('\n');
  return { subject, html, text };
}

/** A simple e-mail address check (what senders type or pick). */
export function isEmailAddress(v: string): boolean {
  return /^[^\s@<>()[\],;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(v) && v.length <= 254;
}

/**
 * Owner 2026-12-09: a predefined e-mail sent to a news subscriber keeps its layout and gets the subscriber's unsubscribe
 * line at the very end (the List-Unsubscribe headers are added by the outbox, as for every e-mail to a subscriber).
 */
export function withUnsubscribe(html: string, text: string, unsubscribeUrl: string, because: string): { html: string; text: string } {
  const note = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:0 16px 24px;font-size:12px;line-height:1.5;color:${MUTED};${FONT}">`
    + `${esc(because)} <a href="${esc(unsubscribeUrl)}" style="color:${NAVY}">Unsubscribe</a></td></tr></table>`;
  const at = html.lastIndexOf('</body>');
  return {
    html: at < 0 ? html + note : html.slice(0, at) + note + '\n' + html.slice(at),
    text: `${text}\n\n${because} Unsubscribe: ${unsubscribeUrl}`,
  };
}
