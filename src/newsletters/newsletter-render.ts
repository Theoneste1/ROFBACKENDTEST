/**
 * Newsletters (owner 2026-12-10): a newsletter's sections → the designed e-mail (the "Year in review 2026" design the
 * owner approved): ROF blue, table layout and inline styles for e-mail apps, and a <style> block that stacks columns
 * and adjusts sizes on phones (an app that ignores it still shows the desktop layout).
 *
 * Every text is escaped. Inside texts: a blank line starts a new paragraph, **text** is bold, and in the editor's
 * preview anything in [square brackets] is highlighted in yellow (still to be filled in).
 */
import type { ImageRef, NewsletterContent, Section, Stat } from './newsletter-content.js';

export interface RenderOptions {
  /** The address of a photo (null: leave it out). */
  imageSrc: (ref: Exclude<ImageRef, null>) => string | null;
  /** The ROF logo. */
  logoSrc: string | null;
  organization: string;
  contactEmail: string | null;
  /** The website shown in the footer (https only). */
  siteUrl: string | null;
  /** Highlight [placeholders] (the editor's preview). */
  highlightPlaceholders: boolean;
  /** Footer unsubscribe link; '#' in the preview. */
  unsubscribeUrl: string | null;
}

const BLUE = '#00428C';
const NAVY = '#0B2545';
const SKY = '#1F6FC5';
const PALE = '#BFD3EA';
const INK = '#1F2937';
const GREY = '#4B5563';
const MUTED = '#5B6577';
const LINE = '#E5ECF4';
const TINT = '#F3F7FC';
const EDGE = '#D6E2F0';
const FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

export const NEWSLETTER_STYLE = `<style>
body,table,td,p,a,li,div,span{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;text-size-adjust:100%}
.nl-fill{background:#FFF1B8;color:#6B5200;border-radius:3px;padding:0 4px}
@media only screen and (max-width:600px){
.nl-outer{padding:10px 4px !important}
.nl-pad{padding-left:18px !important;padding-right:18px !important}
.nl-text{font-size:15px !important;line-height:1.6 !important}
.nl-h1{font-size:27px !important}
.nl-h2{font-size:21px !important}
.nl-band{padding:44px 22px 40px !important}
.nl-col{display:block !important;width:100% !important;max-width:100% !important;padding:0 0 18px 0 !important}
.nl-tile{width:50% !important}
.nl-head{display:block !important;text-align:left !important;padding-top:8px !important}
.nl-big{font-size:34px !important}
}
</style>`;

export function renderNewsletter(c: NewsletterContent, o: RenderOptions): string {
  const r = new Renderer(o);
  const body = c.sections.map((s) => r.section(s)).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(c.subject || o.organization)}</title>
${NEWSLETTER_STYLE}
</head>
<body style="margin:0;padding:0;background:#E6EEF7;-webkit-text-size-adjust:100%;text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#E6EEF7">
<tr><td class="nl-outer" align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:640px;${FONT}color:${INK}">
${r.header(c.issueLabel)}
${body}
${r.footer()}
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Plain-text version (for the e-mail's text part later, and for checks). */
export function newsletterText(c: NewsletterContent): string {
  const out: string[] = [];
  const add = (...xs: string[]) => xs.filter((x) => x.trim()).forEach((x) => out.push(x.replace(/\*\*(.+?)\*\*/g, '$1')));
  const stats = (items: Stat[]) => items.map((i) => `${i.value} ${i.label}`.trim()).join(' · ');
  for (const s of c.sections) {
    switch (s.type) {
      case 'hero': add(s.kicker, s.title, s.text); break;
      case 'text': add(s.heading, s.body); break;
      case 'callout': add(s.title, s.text, s.buttonUrl ? `${s.buttonLabel}: ${s.buttonUrl}` : ''); break;
      case 'stats': add(s.title, s.intro, stats(s.items), s.note); break;
      case 'feature': add(s.title, s.text, stats(s.items), s.note, s.buttonUrl ? `${s.buttonLabel}: ${s.buttonUrl}` : ''); break;
      case 'article': add(s.title, s.body); break;
      case 'cards': add(s.title, s.intro, ...s.items.map((i) => `${i.title} (${i.subtitle}): ${i.text}`), s.quote ? `"${s.quote}" ${s.quoteBy}` : ''); break;
      case 'gallery': add(s.title, s.intro, ...s.items.map((i) => `${i.title}: ${i.text}`)); break;
      case 'bars': add(s.title, s.intro, ...s.items.map((i) => `${i.label}: ${i.value} ${i.detail}`), s.note); break;
      case 'people': add(s.title, s.intro, ...s.items.map((i) => `${i.name}: ${i.label} ${i.highlight} (${i.sub})`)); break;
      case 'logos': add(s.title, s.intro, ...s.items.map((i) => [i.name, i.text].filter(Boolean).join(': ')), s.note); break;
    }
    out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

class Renderer {
  constructor(private readonly o: RenderOptions) {}

  // ── Pieces ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** One line of text: escaped, **bold**, [placeholders]. */
  private inline(s: string): string {
    let h = esc(s).replace(/\*\*(.+?)\*\*/g, `<strong>$1</strong>`);
    if (this.o.highlightPlaceholders) h = h.replace(/\[[^\]\n]{1,120}\]/g, (m) => `<span class="nl-fill" style="background:#FFF1B8;color:#6B5200;border-radius:3px;padding:0 4px">${m}</span>`);
    return h.replace(/\n/g, '<br>');
  }

  /** Paragraphs (a blank line between them). */
  private paras(s: string, style: string, cls = 'nl-text'): string {
    return s.trim().split(/\n\s*\n/).filter((p) => p.trim())
      .map((p) => `<p class="${cls}" style="${style}">${this.inline(p.trim())}</p>`).join('');
  }

  private src(ref: ImageRef): string | null {
    return ref ? this.o.imageSrc(ref) : null;
  }

  private kicker(s: string, color = SKY, align = 'left'): string {
    return s ? `<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:${color};text-align:${align}">${this.inline(s)}</p>` : '';
  }

  private h2(s: string, color = NAVY, align = 'left'): string {
    return s ? `<h2 class="nl-h2" style="margin:0 0 8px;font-size:24px;line-height:1.25;color:${color};text-align:${align}">${this.inline(s)}</h2>` : '';
  }

  private button(label: string, url: string, invert = false, center = false): string {
    if (!label || !url) return '';
    const bg = invert ? '#ffffff' : BLUE;
    const fg = invert ? BLUE : '#ffffff';
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="${center ? 'margin:0 auto' : ''}"><tr>
      <td style="border-radius:8px;background:${bg}"><a href="${esc(url)}" target="_blank" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:700;color:${fg};text-decoration:none;border-radius:8px">${this.inline(label)}</a></td>
    </tr></table>`;
  }

  private img(ref: ImageRef, alt: string, radius = 12, margin = '0 0 18px'): string {
    const s = this.src(ref);
    return s ? `<img src="${esc(s)}" width="560" alt="${esc(alt)}" style="display:block;width:100%;max-width:560px;height:auto;border:0;border-radius:${radius}px;margin:${margin}">` : '';
  }

  /** A photo band with text over it (falls back to ROF blue where background images are not shown). */
  private band(ref: ImageRef, inner: string, align: 'left' | 'center', pad = '56px 40px 48px'): string {
    const s = this.src(ref);
    const bg = s ? ` background="${esc(s)}"` : '';
    const css = s ? `background-image:url('${esc(s)}');background-size:cover;background-position:center;` : `background-image:linear-gradient(135deg,${BLUE} 0%,${SKY} 100%);`;
    return `<tr><td${bg} bgcolor="${BLUE}" class="nl-band" align="${align}" style="background-color:${BLUE};${css}padding:${pad}">${inner}</td></tr>`;
  }

  private bigStats(items: Stat[], light = false): string {
    if (!items.length) return '';
    const cells = items.map((s, i) => `<td align="center" style="padding:0 20px;${i ? `border-left:1px solid ${light ? EDGE : '#5B86C0'};` : ''}">
        <div class="nl-big" style="font-size:44px;font-weight:700;line-height:1;color:${light ? BLUE : '#ffffff'}">${this.inline(s.value)}</div>
        <div style="margin-top:6px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:${light ? MUTED : PALE}">${this.inline(s.label)}</div></td>`).join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr>${cells}</tr></table>`;
  }

  private white(inner: string, pad = '36px 40px 32px', bg = '#ffffff', top = true): string {
    return `<tr><td class="nl-pad" style="background:${bg};padding:${pad};${top ? `border-top:1px solid ${LINE};` : ''}">${inner}</td></tr>`;
  }

  /** Two columns on a computer, one under the other on a phone. */
  private twoCols(cells: string[]): string {
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += 2) {
      const a = cells[i];
      const b = cells[i + 1];
      rows.push(`<tr>
        <td class="nl-col" width="50%" valign="top" style="padding:0 8px 18px 0">${a}</td>
        <td class="nl-col" width="50%" valign="top" style="padding:0 0 18px 8px">${b ?? ''}</td></tr>`);
    }
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table>`;
  }

  // ── Header and footer ───────────────────────────────────────────────────────────────────────────────────────────

  header(issueLabel: string): string {
    const logo = this.o.logoSrc
      ? `<img src="${esc(this.o.logoSrc)}" width="44" height="44" alt="ROF" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:12px">` : '';
    return `<tr><td class="nl-pad" style="background:${BLUE};padding:20px 32px;border-radius:14px 14px 0 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td class="nl-head" style="vertical-align:middle;white-space:nowrap">${logo}<span style="vertical-align:middle;color:#ffffff;font-size:17px;font-weight:600">${esc(this.o.organization)}</span></td>
      <td class="nl-head" align="right" style="vertical-align:middle;color:${PALE};font-size:12px;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap">${this.inline(issueLabel)}</td>
    </tr></table>
  </td></tr>`;
  }

  footer(): string {
    const site = this.o.siteUrl;
    const contact = [
      this.o.contactEmail ? `<a href="mailto:${esc(this.o.contactEmail)}" style="color:#ffffff">${esc(this.o.contactEmail)}</a>` : '',
      site ? `<a href="${esc(site)}" style="color:#ffffff">${esc(site.replace(/^https:\/\//, ''))}</a>` : '',
    ].filter(Boolean).join(' · ');
    const unsub = this.o.unsubscribeUrl
      ? `<br><span style="display:inline-block;margin-top:10px;font-size:12px;color:#8FA9C8">You receive this e-mail because you subscribed to ${esc(this.o.organization)} news. <a href="${esc(this.o.unsubscribeUrl)}" style="color:${PALE}">Unsubscribe</a></span>` : '';
    return `<tr><td class="nl-pad" align="center" style="background:${NAVY};padding:24px 32px;border-radius:0 0 14px 14px;font-size:13px;line-height:1.7;color:${PALE}">
    <strong style="color:#ffffff">${esc(this.o.organization)}</strong>${contact ? `<br>${contact}` : ''}${unsub}
  </td></tr>`;
  }

  // ── Sections ────────────────────────────────────────────────────────────────────────────────────────────────────

  section(s: Section): string {
    const T = `margin:0 0 16px;font-size:16px;line-height:1.7;color:${INK}`;
    const G = `margin:0 0 22px;font-size:16px;line-height:1.7;color:${GREY}`;
    switch (s.type) {
      case 'hero':
        return this.band(s.image, `
    ${this.kicker(s.kicker, PALE)}
    ${s.title ? `<h1 class="nl-h1" style="margin:0 0 16px;font-size:36px;line-height:1.15;color:#ffffff;font-weight:700">${this.inline(s.title)}</h1>` : ''}
    ${this.paras(s.text, 'margin:0;font-size:17px;line-height:1.6;color:#E6EEF7;max-width:470px')}`, 'left', '64px 40px 56px');

      case 'text': {
        const center = s.align === 'center';
        const head = s.heading ? `<h2 class="nl-h2" style="margin:0 0 14px;font-size:22px;line-height:1.3;color:${NAVY};text-align:${s.align}">${this.inline(s.heading)}</h2>` : '';
        return this.white(`${head}${this.paras(s.body, `${T};text-align:${center ? 'center' : 'left'}`)}`, '32px 40px 16px', '#ffffff', false);
      }

      case 'callout':
        return this.white(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${TINT};border:1px solid ${EDGE};border-radius:12px"><tr><td style="padding:22px 24px">
        ${s.badge ? `<span style="display:inline-block;background:#1B8A4B;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:4px 10px;border-radius:20px">${this.inline(s.badge)}</span>` : ''}
        ${s.title ? `<p style="margin:12px 0 6px;font-size:19px;font-weight:700;color:${NAVY}">${this.inline(s.title)}</p>` : ''}
        ${this.paras(s.text, `margin:0 0 16px;font-size:15px;line-height:1.6;color:${GREY}`)}
        ${this.button(s.buttonLabel, s.buttonUrl)}
      </td></tr></table>`, '12px 40px 32px', '#ffffff', false);

      case 'stats': {
        if (s.tone === 'light') {
          const cells = s.items.map((i, n) => `<td class="nl-col" align="center" style="padding:20px 8px;${n ? `border-left:1px solid ${LINE};` : ''}"><div style="font-size:30px;font-weight:700;color:${BLUE};line-height:1">${this.inline(i.value)}</div><div style="margin-top:6px;font-size:13px;color:${MUTED}">${this.inline(i.label)}</div></td>`).join('');
          return this.white(`${this.kicker(s.kicker)}${this.h2(s.title)}${this.paras(s.intro, G)}
    ${s.items.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;border:1px solid ${EDGE};border-radius:12px"><tr>${cells}</tr></table>` : ''}
    ${s.note ? this.paras(s.note, `margin:22px 0 0;font-size:16px;line-height:1.7;color:${GREY}`) : ''}`, '36px 40px 32px', TINT);
        }
        const tiles = s.items.map((i) => `<div class="nl-tile" style="display:inline-block;width:33.33%;vertical-align:top;padding:12px 6px;box-sizing:border-box"><div class="nl-big" style="font-size:40px;font-weight:700;color:#ffffff;line-height:1">${this.inline(i.value)}</div><div style="margin-top:6px;font-size:13px;line-height:1.4;color:${PALE}">${this.inline(i.label)}</div></div>`).join('');
        return `<tr><td class="nl-pad" style="background:${BLUE};padding:36px 32px 28px">
    ${this.kicker(s.kicker, PALE, 'center')}
    ${s.title ? `<p style="margin:0 0 22px;font-size:22px;font-weight:700;color:#ffffff;text-align:center">${this.inline(s.title)}</p>` : ''}
    ${this.paras(s.intro, `margin:0 0 18px;font-size:15px;line-height:1.6;color:${PALE};text-align:center`)}
    <div style="font-size:0;text-align:center">${tiles}</div>
    ${this.paras(s.note, `margin:14px 0 0;font-size:14px;line-height:1.6;color:${PALE};text-align:center`)}
  </td></tr>`;
      }

      case 'feature':
        return this.band(s.image, `
    ${s.badge ? `<span style="display:inline-block;background:#ffffff;color:${BLUE};font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;padding:5px 12px;border-radius:20px">${this.inline(s.badge)}</span>` : ''}
    ${s.title ? `<p class="nl-h1" style="margin:16px 0 10px;font-size:30px;line-height:1.2;font-weight:700;color:#ffffff">${this.inline(s.title)}</p>` : ''}
    ${this.paras(s.text, 'margin:0 auto 24px;font-size:16px;line-height:1.6;color:#E6EEF7;max-width:480px')}
    ${this.bigStats(s.items)}
    ${s.buttonLabel && s.buttonUrl ? `<div style="height:24px;line-height:24px;font-size:0">&nbsp;</div>${this.button(s.buttonLabel, s.buttonUrl, true, true)}` : ''}
    ${this.paras(s.note, `margin:24px auto 0;font-size:14px;line-height:1.6;color:${PALE};max-width:480px`)}`, 'center', '48px 40px 40px');

      case 'article':
        return this.white(`${this.kicker(s.kicker)}${this.h2(s.title)}<div style="height:10px;line-height:10px;font-size:0">&nbsp;</div>${this.img(s.image, s.title)}${this.paras(s.body, T)}`, '40px 40px 16px');

      case 'cards': {
        const cards = s.items.map((i) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${EDGE};border-radius:12px"><tr><td style="padding:18px 18px 16px">
            <p style="margin:0;font-size:22px;font-weight:800;color:${BLUE};letter-spacing:.02em">${this.inline(i.title)}</p>
            ${i.subtitle ? `<p style="margin:2px 0 10px;font-size:13px;color:${MUTED}">${this.inline(i.subtitle)}</p>` : ''}
            ${this.paras(i.text, `margin:0;font-size:14px;line-height:1.6;color:${INK}`)}
          </td></tr></table>`);
        const quote = s.quote ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 8px"><tr>
      <td style="border-left:4px solid ${BLUE};padding:4px 0 4px 18px">
        <p class="nl-text" style="margin:0 0 8px;font-size:17px;line-height:1.6;font-style:italic;color:${INK}">“${this.inline(s.quote)}”</p>
        ${s.quoteBy ? `<p style="margin:0;font-size:13px;color:${MUTED}">${this.inline(s.quoteBy)}</p>` : ''}
      </td></tr></table>` : '';
        return this.white(`${this.kicker(s.kicker)}${this.h2(s.title)}${this.paras(s.intro, G)}${this.img(s.image, s.title, 12, '0 0 22px')}${cards.length ? this.twoCols(cards) : ''}${quote}`, '36px 40px 24px');
      }

      case 'gallery': {
        const items = s.items.map((i) => `${this.img(i.image, i.title, 10, '0')}
          ${i.label ? `<p style="margin:12px 0 2px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${SKY}">${this.inline(i.label)}</p>` : '<div style="height:12px"></div>'}
          ${i.title ? `<p style="margin:0 0 6px;font-size:17px;font-weight:700;color:${NAVY}">${this.inline(i.title)}</p>` : ''}
          ${this.paras(i.text, `margin:0;font-size:14px;line-height:1.6;color:${GREY}`)}`);
        return this.white(`${this.kicker(s.kicker)}${this.h2(s.title)}${this.paras(s.intro, G)}${items.length ? this.twoCols(items) : ''}`, '36px 40px 20px', TINT);
      }

      case 'bars': {
        const max = Math.max(1, ...s.items.map((i) => i.value));
        const shades = [BLUE, SKY, '#5B9BE0', '#8FB8E8'];
        const rows = s.items.map((i, n) => {
          const pct = Math.max(2, Math.round((i.value / max) * 100));
          const rest = 100 - pct;
          return `<tr><td style="padding:0 0 14px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="font-size:15px;font-weight:700;color:${NAVY}">${this.inline(i.label)}</td>
          <td align="right" style="font-size:14px;color:${GREY}"><strong style="color:${BLUE}">${i.value.toLocaleString('en-US')}</strong>${i.detail ? ` ${this.inline(i.detail)}` : ''}</td>
        </tr></table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px;background:#E6EEF7;border-radius:6px"><tr><td width="${pct}%" style="height:10px;line-height:10px;font-size:0;border-radius:6px;background:${shades[n % shades.length]}">&nbsp;</td>${rest ? `<td width="${rest}%" style="font-size:0">&nbsp;</td>` : ''}</tr></table>
      </td></tr>`;
        }).join('');
        return this.white(`${this.kicker(s.kicker)}${this.h2(s.title)}${this.paras(s.intro, G)}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>
    ${this.paras(s.note, `margin:8px 0 0;font-size:14px;line-height:1.6;color:${MUTED}`)}`);
      }

      case 'logos': {
        // Funders and partners (owner 2026-12-10: "and their logos"): a white card each, the logo in its own colours.
        const cards = s.items.map((i) => {
          const src = this.src(i.image);
          const logo = src
            ? `<img src="${esc(src)}" width="150" alt="${esc(i.name)}" style="display:block;width:150px;max-width:100%;height:auto;max-height:70px;margin:0 auto 12px;border:0">`
            : `<div style="height:70px;line-height:70px;margin:0 auto 12px;font-size:12px;color:${MUTED};text-align:center;border:1px dashed ${EDGE};border-radius:8px">Logo</div>`;
          return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${EDGE};border-radius:12px;background:#ffffff"><tr><td align="center" style="padding:20px 14px 18px">
          ${logo}
          ${i.name ? `<p style="margin:0;font-size:15px;font-weight:700;color:${NAVY}">${this.inline(i.name)}</p>` : ''}
          ${i.text ? `<p style="margin:4px 0 0;font-size:12px;line-height:1.5;color:${MUTED}">${this.inline(i.text)}</p>` : ''}
        </td></tr></table>`;
        });
        const perRow = 3;
        const rows: string[] = [];
        for (let k = 0; k < cards.length; k += perRow) {
          const slice = cards.slice(k, k + perRow);
          rows.push(`<tr>${slice.map((c, j) => `<td class="nl-col" width="33%" valign="top" style="padding:0 ${j < perRow - 1 ? 6 : 0}px 12px ${j ? 6 : 0}px">${c}</td>`).join('')}</tr>`);
        }
        return this.white(`${this.kicker(s.kicker, SKY, 'center')}${this.h2(s.title, NAVY, 'center')}
    ${this.paras(s.intro, `margin:0 auto 22px;font-size:16px;line-height:1.7;color:${GREY};text-align:center;max-width:500px`)}
    ${rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table>` : ''}
    ${this.paras(s.note, `margin:12px 0 0;font-size:15px;line-height:1.6;color:${GREY};text-align:center`)}`);
      }

      case 'people': {
        const shades = [BLUE, SKY, '#5B9BE0'];
        const cards = s.items.map((i, n) => {
          const src = this.src(i.image);
          const initial = (i.name.replace(/\[[^\]]*\]/g, '').trim()[0] ?? '?').toUpperCase();
          const face = src
            ? `<img src="${esc(src)}" width="84" height="84" alt="${esc(i.name)}" style="display:block;width:84px;height:84px;border-radius:50%;border:3px solid ${PALE};margin:0 auto 12px;object-fit:cover">`
            : `<div style="width:84px;height:84px;border-radius:50%;background:${shades[n % shades.length]};border:3px solid ${PALE};color:#ffffff;font-size:30px;font-weight:700;line-height:84px;text-align:center;margin:0 auto 12px">${esc(initial)}</div>`;
          return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;border-radius:12px"><tr><td align="center" style="padding:24px 14px 22px">
          ${face}
          <p style="margin:0 0 2px;font-size:17px;font-weight:700;color:${NAVY}">${this.inline(i.name)}</p>
          ${i.detail ? `<p style="margin:0 0 12px;font-size:12px;color:${MUTED}">${this.inline(i.detail)}</p>` : ''}
          ${i.label ? `<p style="margin:0;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${SKY}">${this.inline(i.label)}</p>` : ''}
          ${i.highlight ? `<p style="margin:2px 0 0;font-size:20px;font-weight:800;color:${BLUE}">${this.inline(i.highlight)}</p>` : ''}
          ${i.sub ? `<p style="margin:2px 0 0;font-size:12px;line-height:1.4;color:${MUTED}">${this.inline(i.sub)}</p>` : ''}
        </td></tr></table>`;
        });
        const perRow = 3;
        const rows: string[] = [];
        for (let k = 0; k < cards.length; k += perRow) {
          const slice = cards.slice(k, k + perRow);
          rows.push(`<tr>${slice.map((c, j) => `<td class="nl-col" width="33%" valign="top" style="padding:0 ${j < perRow - 1 ? 6 : 0}px 16px ${j ? 6 : 0}px">${c}</td>`).join('')}</tr>`);
        }
        return `<tr><td class="nl-pad" style="background:${NAVY};padding:40px 32px 28px">
    ${this.kicker(s.kicker, '#8FB8E8', 'center')}
    ${this.h2(s.title, '#ffffff', 'center')}
    ${this.paras(s.intro, `margin:0 auto 26px;font-size:16px;line-height:1.7;color:${PALE};text-align:center;max-width:500px`)}
    ${rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table>` : ''}
  </td></tr>`;
      }
    }
  }
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
