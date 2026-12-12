/**
 * Newsletters (owner 2026-12-10): what a newsletter is made of, and the check every save goes through.
 *
 * A newsletter is a subject, a preview line, an issue label ("Newsletter · December 2026") and a list of sections.
 * Each section has a type (its layout) and only text, numbers, links and photos: never HTML. The renderer
 * (newsletter-render.ts) turns it into the e-mail, so the design cannot be broken from the form.
 *
 * Photos are either one of the built-in ROF photos (tinted copies served by the website, BUILT_IN_IMAGES) or a photo
 * uploaded to this newsletter ({ kind: 'file', id }).
 */
import { HttpStatus } from '@nestjs/common';

import { AppError } from '../common/errors/app-error.js';

/** Built-in photos: the website's own photos in ROF blue (frontend public/newsletter/<key>.jpg). */
export const BUILT_IN_IMAGES = [
  'pamo-stage', 'pamo-flags', 'pamo-team', 'exam-hall', 'students-solving', 'teacher-explaining', 'teachers-workshop',
] as const;
export type BuiltInImage = (typeof BUILT_IN_IMAGES)[number];

export type ImageRef = { kind: 'builtin'; key: BuiltInImage } | { kind: 'file'; id: string } | null;

export interface Stat { value: string; label: string }

export type Section =
  | { id: string; type: 'hero'; kicker: string; title: string; text: string; image: ImageRef }
  | { id: string; type: 'text'; heading: string; body: string; align: 'left' | 'center' }
  | { id: string; type: 'callout'; badge: string; title: string; text: string; buttonLabel: string; buttonUrl: string }
  | { id: string; type: 'stats'; kicker: string; title: string; tone: 'blue' | 'light'; intro: string; items: Stat[]; note: string }
  | { id: string; type: 'feature'; badge: string; title: string; text: string; image: ImageRef; items: Stat[]; note: string; buttonLabel: string; buttonUrl: string }
  | { id: string; type: 'article'; kicker: string; title: string; image: ImageRef; body: string }
  | { id: string; type: 'cards'; kicker: string; title: string; intro: string; image: ImageRef; items: Array<{ title: string; subtitle: string; text: string }>; quote: string; quoteBy: string }
  | { id: string; type: 'gallery'; kicker: string; title: string; intro: string; items: Array<{ image: ImageRef; label: string; title: string; text: string }> }
  | { id: string; type: 'bars'; kicker: string; title: string; intro: string; items: Array<{ label: string; value: number; detail: string }>; note: string }
  | { id: string; type: 'people'; kicker: string; title: string; intro: string; items: Array<{ image: ImageRef; name: string; detail: string; label: string; highlight: string; sub: string }> }
  | { id: string; type: 'logos'; kicker: string; title: string; intro: string; items: Array<{ image: ImageRef; name: string; text: string }>; note: string };

export type SectionType = Section['type'];

export interface NewsletterContent {
  subject:    string;
  preheader:  string;
  issueLabel: string;
  sections:   Section[];
}

export const SECTION_TYPES: readonly SectionType[] = ['hero', 'text', 'callout', 'stats', 'feature', 'article', 'cards', 'gallery', 'bars', 'people', 'logos'];

export const LIMITS = { sections: 30, items: 12, short: 200, text: 4000, subject: 200 } as const;

// ── Checking ────────────────────────────────────────────────────────────────────────────────────────────────────

class Bad extends Error {}

function fail(path: string, message: string): never {
  throw new Bad(`${path}: ${message}`);
}

function obj(v: unknown, path: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'must be an object');
  return v as Record<string, unknown>;
}

/** A string (missing = ''), trimmed at the ends only, within `max` characters. */
function str(o: Record<string, unknown>, key: string, path: string, max: number = LIMITS.short): string {
  const v = o[key];
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') fail(`${path}.${key}`, 'must be text');
  const s = v.replace(/\r\n/g, '\n');
  if (s.length > max) fail(`${path}.${key}`, `at most ${max} characters`);
  return s;
}

function url(o: Record<string, unknown>, key: string, path: string): string {
  const s = str(o, key, path, 500).trim();
  if (s && !/^(https?:\/\/|mailto:)\S+$/i.test(s)) fail(`${path}.${key}`, 'must start with https://, http:// or mailto:');
  return s;
}

function list<T>(o: Record<string, unknown>, key: string, path: string, each: (v: unknown, p: string) => T): T[] {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) fail(`${path}.${key}`, 'must be a list');
  if (v.length > LIMITS.items) fail(`${path}.${key}`, `at most ${LIMITS.items} items`);
  return v.map((x, i) => each(x, `${path}.${key}[${i}]`));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function image(o: Record<string, unknown>, key: string, path: string, fileIds: ReadonlySet<string>): ImageRef {
  const v = o[key];
  if (v === undefined || v === null) return null;
  const r = obj(v, `${path}.${key}`);
  if (r.kind === 'builtin' && typeof r.key === 'string' && (BUILT_IN_IMAGES as readonly string[]).includes(r.key)) {
    return { kind: 'builtin', key: r.key as BuiltInImage };
  }
  if (r.kind === 'file' && typeof r.id === 'string' && UUID.test(r.id)) {
    if (!fileIds.has(r.id)) fail(`${path}.${key}`, 'this photo does not belong to this newsletter');
    return { kind: 'file', id: r.id };
  }
  fail(`${path}.${key}`, 'unknown photo');
}

function stat(v: unknown, p: string): Stat {
  const o = obj(v, p);
  return { value: str(o, 'value', p, 40), label: str(o, 'label', p) };
}

function oneOf<T extends string>(o: Record<string, unknown>, key: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly unknown[]).includes(o[key]) ? (o[key] as T) : fallback;
}

function section(v: unknown, p: string, fileIds: ReadonlySet<string>): Section {
  const o = obj(v, p);
  const id = typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(o.id) ? o.id : fail(`${p}.id`, 'missing');
  const T = LIMITS.text;
  switch (o.type) {
    case 'hero':
      return { id, type: 'hero', kicker: str(o, 'kicker', p), title: str(o, 'title', p), text: str(o, 'text', p, T), image: image(o, 'image', p, fileIds) };
    case 'text':
      return { id, type: 'text', heading: str(o, 'heading', p), body: str(o, 'body', p, T), align: oneOf(o, 'align', ['left', 'center'] as const, 'left') };
    case 'callout':
      return { id, type: 'callout', badge: str(o, 'badge', p, 40), title: str(o, 'title', p), text: str(o, 'text', p, T), buttonLabel: str(o, 'buttonLabel', p, 60), buttonUrl: url(o, 'buttonUrl', p) };
    case 'stats':
      return { id, type: 'stats', kicker: str(o, 'kicker', p), title: str(o, 'title', p), tone: oneOf(o, 'tone', ['blue', 'light'] as const, 'blue'), intro: str(o, 'intro', p, T), items: list(o, 'items', p, stat), note: str(o, 'note', p, T) };
    case 'feature':
      return {
        id, type: 'feature', badge: str(o, 'badge', p, 40), title: str(o, 'title', p), text: str(o, 'text', p, T), image: image(o, 'image', p, fileIds),
        items: list(o, 'items', p, stat), note: str(o, 'note', p, T), buttonLabel: str(o, 'buttonLabel', p, 60), buttonUrl: url(o, 'buttonUrl', p),
      };
    case 'article':
      return { id, type: 'article', kicker: str(o, 'kicker', p), title: str(o, 'title', p), image: image(o, 'image', p, fileIds), body: str(o, 'body', p, T) };
    case 'cards':
      return {
        id, type: 'cards', kicker: str(o, 'kicker', p), title: str(o, 'title', p), intro: str(o, 'intro', p, T), image: image(o, 'image', p, fileIds),
        items: list(o, 'items', p, (x, q) => { const i = obj(x, q); return { title: str(i, 'title', q), subtitle: str(i, 'subtitle', q), text: str(i, 'text', q, T) }; }),
        quote: str(o, 'quote', p, T), quoteBy: str(o, 'quoteBy', p),
      };
    case 'gallery':
      return {
        id, type: 'gallery', kicker: str(o, 'kicker', p), title: str(o, 'title', p), intro: str(o, 'intro', p, T),
        items: list(o, 'items', p, (x, q) => { const i = obj(x, q); return { image: image(i, 'image', q, fileIds), label: str(i, 'label', q), title: str(i, 'title', q), text: str(i, 'text', q, T) }; }),
      };
    case 'bars':
      return {
        id, type: 'bars', kicker: str(o, 'kicker', p), title: str(o, 'title', p), intro: str(o, 'intro', p, T),
        items: list(o, 'items', p, (x, q) => {
          const i = obj(x, q);
          const value = Number(i.value ?? 0);
          if (!Number.isFinite(value) || value < 0 || value > 1e9) fail(`${q}.value`, 'must be a number from 0');
          return { label: str(i, 'label', q), value, detail: str(i, 'detail', q) };
        }),
        note: str(o, 'note', p, T),
      };
    case 'people':
      return {
        id, type: 'people', kicker: str(o, 'kicker', p), title: str(o, 'title', p), intro: str(o, 'intro', p, T),
        items: list(o, 'items', p, (x, q) => {
          const i = obj(x, q);
          return { image: image(i, 'image', q, fileIds), name: str(i, 'name', q), detail: str(i, 'detail', q), label: str(i, 'label', q, 40), highlight: str(i, 'highlight', q), sub: str(i, 'sub', q) };
        }),
      };
    case 'logos':
      return {
        id, type: 'logos', kicker: str(o, 'kicker', p), title: str(o, 'title', p), intro: str(o, 'intro', p, T),
        items: list(o, 'items', p, (x, q) => { const i = obj(x, q); return { image: image(i, 'image', q, fileIds), name: str(i, 'name', q), text: str(i, 'text', q) }; }),
        note: str(o, 'note', p, T),
      };
    default:
      fail(`${p}.type`, 'unknown section type');
  }
}

/**
 * The checked newsletter (unknown keys dropped), or 400 NEWSLETTER_INVALID naming the first problem.
 * `fileIds`: the photos uploaded to this newsletter (the only uploaded photos it may use).
 */
export function checkContent(input: unknown, fileIds: ReadonlySet<string>): NewsletterContent {
  try {
    const o = obj(input, 'newsletter');
    const sections = Array.isArray(o.sections) ? o.sections : fail('sections', 'must be a list');
    if (sections.length > LIMITS.sections) fail('sections', `at most ${LIMITS.sections} sections`);
    const out: NewsletterContent = {
      subject:    str(o, 'subject', 'newsletter', LIMITS.subject),
      preheader:  str(o, 'preheader', 'newsletter'),
      issueLabel: str(o, 'issueLabel', 'newsletter', 80),
      sections:   sections.map((s, i) => section(s, `sections[${i}]`, fileIds)),
    };
    const ids = new Set(out.sections.map((s) => s.id));
    if (ids.size !== out.sections.length) fail('sections', 'two sections have the same id');
    return out;
  } catch (e) {
    if (e instanceof Bad) throw new AppError(HttpStatus.BAD_REQUEST, 'NEWSLETTER_INVALID', `The newsletter could not be saved: ${e.message}.`);
    throw e;
  }
}

/** Every uploaded photo a newsletter uses. */
export function usedFileIds(c: NewsletterContent): Set<string> {
  const ids = new Set<string>();
  const add = (r: ImageRef) => { if (r?.kind === 'file') ids.add(r.id); };
  for (const s of c.sections) {
    if ('image' in s) add(s.image);
    if (s.type === 'gallery' || s.type === 'people' || s.type === 'logos') s.items.forEach((i) => add(i.image));
  }
  return ids;
}
