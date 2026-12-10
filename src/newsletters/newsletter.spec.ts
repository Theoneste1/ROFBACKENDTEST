import { AppError } from '../common/errors/app-error.js';
import { checkContent, usedFileIds, type NewsletterContent } from './newsletter-content.js';
import { newsletterText, renderNewsletter, type RenderOptions } from './newsletter-render.js';
import { template } from './newsletter-templates.js';

const FILE = '3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';

const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({
  imageSrc: (r) => (r.kind === 'builtin' ? `https://lms.rwandaolympiadfoundation.org/newsletter/${r.key}.jpg` : `https://files.example/${r.id}.jpg`),
  logoSrc: 'https://lms.rwandaolympiadfoundation.org/logo.png',
  organization: 'Rwanda Olympiad Foundation',
  contactEmail: 'info@rwandaolympiadfoundation.org',
  siteUrl: 'https://lms.rwandaolympiadfoundation.org',
  highlightPlaceholders: false,
  unsubscribeUrl: 'https://lms.rwandaolympiadfoundation.org/unsubscribe?t=abc',
  ...o,
});

function code(fn: () => unknown): string | undefined {
  try { fn(); } catch (e) { return e instanceof AppError ? (e.getResponse() as { code?: string }).code : 'OTHER'; }
  return undefined;
}

describe('newsletter templates (owner 2026-12-10)', () => {
  it('the 2026 year-end letter passes the check unchanged and has every part the owner asked for', () => {
    const t = template('year-2026');
    expect(checkContent(JSON.parse(JSON.stringify(t)), new Set())).toEqual(t);
    const html = renderNewsletter(t, opts());
    for (const s of ['Pan-African Informatics Olympiad', 'PAMO', 'EAMO', 'EGMO', 'IMO', 'April Camp', 'Summer Camp', 'Kangaroo Camp', 'December Camp',
      'Invitation Selection Tests', 'Physics', 'Computing', 'Mathematics', 'MIT', 'Our new coaches', 'Kagaba', 'Esther', 'Emmanuel', 'Ange', 'Savio', 'Marie Claire', 'voted new coaches in all three Olympiad pathways', 'A life-changing game', 'Dorcas', 'Bonte', 'Zawadi', 'Belinda', 'worked with Theoneste', 'Queen Nkundabagenzi joins ROF as Finance Manager', 'Thank you, Head Coaches', 'Thank you to our Mathematics teachers', 'Thank you to our team leaders', 'MIT Camp', 'Thank you to our funders', 'who believed in our vision and joined us to transform the lives of young people', 'We could not have done this without your support.', '[Funder name]', 'African Olympiad Academy (AOA)</strong> for hosting our MIT Camp', 'University of Rwanda, College of Science and Technology (UR-CST)', 'with UR-CST, the East African Mathematical Olympiad', 'escorted Team Rwanda', 'Groupe Scolaire Officiel de Butare', 'Hope Haven Christian School', 'G.S Paysannat L B', 'Kagarama Secondary School', 'Claudine', 'Innocent', 'Rodrigue', 'Norbert', 'Registration for 2027 is open!', '52,348', '247', '27']) {
      expect(html).toContain(s);
    }
    expect(html).toContain('https://lms.rwandaolympiadfoundation.org/competitions/register');
    expect(html).toContain('https://lms.rwandaolympiadfoundation.org/newsletter/pamo-stage.jpg');
  });

  it('a blank newsletter passes the check too', () => {
    expect(checkContent(template('blank'), new Set()).sections).toHaveLength(2);
  });
});

describe('newsletter rendering', () => {
  const t = template('year-2026');

  it('highlights [placeholders] only in the preview', () => {
    expect(renderNewsletter(t, opts({ highlightPlaceholders: true }))).toContain('<span class="nl-fill"');
    expect(renderNewsletter(t, opts())).not.toContain('<span class="nl-fill"');
  });

  it('escapes every text: no HTML can be typed into a section', () => {
    const c: NewsletterContent = { subject: '<b>', preheader: '<i>', issueLabel: '<u>', sections: [
      { id: 'a', type: 'text', heading: '<script>alert(1)</script>', body: 'x <img src=x onerror=alert(1)> **bold**', align: 'left' },
    ] };
    const html = renderNewsletter(checkContent(c, new Set()), opts());
    expect(html).not.toMatch(/<script>|<img src=x|<b>|<i>|<u>/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('keeps the subscriber footer with the unsubscribe link, and the phone layout', () => {
    const html = renderNewsletter(t, opts());
    expect(html).toContain('href="https://lms.rwandaolympiadfoundation.org/unsubscribe?t=abc"');
    expect(html).toContain('@media only screen and (max-width:600px)');
    expect(html).toContain('class="nl-col"');
  });

  it('draws bars in proportion to the largest value', () => {
    const html = renderNewsletter(t, opts());
    expect(html).toContain('width="100%" style="height:10px');   // Mathematics, 121
    expect(html).toContain('width="79%" style="height:10px');    // Physics, 95
    expect(html).toContain('width="67%" style="height:10px');    // Computing, 81
  });

  it('a plain-text version carries the words and links without markup', () => {
    const text = newsletterText(t);
    expect(text).toContain('Invitation Selection Tests');
    expect(text).toContain('Register your school: https://lms.rwandaolympiadfoundation.org/competitions/register');
    expect(text).not.toContain('**');
    expect(text).not.toContain('<');
  });
});

describe('newsletter check', () => {
  const base = () => JSON.parse(JSON.stringify(template('blank'))) as Record<string, any>;

  it('refuses unknown section types, missing ids, duplicate ids and too long texts (400 NEWSLETTER_INVALID)', () => {
    const a = base(); a.sections[0].type = 'html';
    expect(code(() => checkContent(a, new Set()))).toBe('NEWSLETTER_INVALID');
    const b = base(); delete b.sections[0].id;
    expect(code(() => checkContent(b, new Set()))).toBe('NEWSLETTER_INVALID');
    const c = base(); c.sections[1].id = c.sections[0].id;
    expect(code(() => checkContent(c, new Set()))).toBe('NEWSLETTER_INVALID');
    const d = base(); d.subject = 'x'.repeat(201);
    expect(code(() => checkContent(d, new Set()))).toBe('NEWSLETTER_INVALID');
  });

  it('accepts only http(s) and mailto links', () => {
    const c = base();
    c.sections.push({ id: 'c', type: 'callout', badge: '', title: '', text: '', buttonLabel: 'Go', buttonUrl: 'javascript:alert(1)' });
    expect(code(() => checkContent(c, new Set()))).toBe('NEWSLETTER_INVALID');
    c.sections[2].buttonUrl = 'mailto:info@rwandaolympiadfoundation.org';
    expect(code(() => checkContent(c, new Set()))).toBeUndefined();
  });

  it('a photo is a built-in ROF photo or one uploaded to THIS newsletter', () => {
    const c = base();
    c.sections[0].image = { kind: 'file', id: FILE };
    expect(code(() => checkContent(c, new Set()))).toBe('NEWSLETTER_INVALID');
    const ok = checkContent(c, new Set([FILE]));
    expect(usedFileIds(ok)).toEqual(new Set([FILE]));
    c.sections[0].image = { kind: 'builtin', key: '../../etc/passwd' };
    expect(code(() => checkContent(c, new Set()))).toBe('NEWSLETTER_INVALID');
  });

  it('drops keys it does not know', () => {
    const c = base(); c.sections[0].onclick = 'x'; c.extra = 1;
    const out = checkContent(c, new Set()) as unknown as Record<string, any>;
    expect(out.extra).toBeUndefined();
    expect(out.sections[0].onclick).toBeUndefined();
  });
});

describe('logos (owner 2026-12-10: the funders "and their logos")', () => {
  it('shows each uploaded logo in its own colours with the name, and a "Logo" space until one is uploaded', () => {
    const c: NewsletterContent = { subject: '', preheader: '', issueLabel: '', sections: [
      { id: 'f', type: 'logos', kicker: '', title: 'Thank you to our funders', intro: '', note: '', items: [
        { image: { kind: 'file', id: FILE }, name: 'Funder A', text: 'Camps' },
        { image: null, name: 'Funder B', text: '' },
      ] },
    ] };
    const checked = checkContent(c, new Set([FILE]));
    expect(usedFileIds(checked)).toEqual(new Set([FILE]));
    const html = renderNewsletter(checked, opts());
    expect(html).toContain(`src="https://files.example/${FILE}.jpg" width="150" alt="Funder A"`);
    expect(html).toContain('>Logo</div>');
    expect(newsletterText(checked)).toContain('Funder A: Camps');
  });
});
