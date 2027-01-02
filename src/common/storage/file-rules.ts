/**
 * Upload rules per file purpose: allowed content types and size limits.
 *
 * Types are checked against the DETECTED type (magic bytes), never against
 * the Content-Type or extension the client sent.
 */
import { FilePurpose } from '../../generated/prisma/client.js';

export const MIME = {
  PDF:  'application/pdf',
  JPEG: 'image/jpeg',
  PNG:  'image/png',
  WEBP: 'image/webp',
  GIF:  'image/gif',
  HEIC: 'image/heic',
  HEIF: 'image/heif',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  DOC:  'application/msword',
  PPTX: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  PPT:  'application/vnd.ms-powerpoint',
  ZIP:  'application/zip',
  EPUB: 'application/epub+zip',
  TXT:  'text/plain',
} as const;

const IMAGES = [MIME.JPEG, MIME.PNG, MIME.WEBP, MIME.GIF, MIME.HEIC, MIME.HEIF];

const MB = 1024 * 1024;

export interface FileRule {
  allowed: ReadonlySet<string>;
  maxBytes: number;
  /** Storage key prefix. */
  folder: string;
}

export const FILE_RULES: Record<FilePurpose, FileRule> = {
  SUBMISSION: {
    // Phone photos of handwritten solutions are common — HEIC included.
    allowed:  new Set([MIME.PDF, ...IMAGES, MIME.DOCX, MIME.DOC, MIME.ZIP, MIME.TXT]),
    maxBytes: 20 * MB,
    folder:   'submissions',
  },
  FEEDBACK: {
    allowed:  new Set([MIME.PDF, ...IMAGES, MIME.DOCX, MIME.DOC, MIME.TXT]),
    maxBytes: 10 * MB,
    folder:   'feedback',
  },
  ASSIGNMENT_BRIEF: {
    allowed:  new Set([MIME.PDF, ...IMAGES, MIME.DOCX, MIME.DOC, MIME.ZIP, MIME.TXT]),
    maxBytes: 20 * MB,
    folder:   'assignments',
  },
  RESOURCE: {
    allowed:  new Set([
      MIME.PDF, ...IMAGES, MIME.DOCX, MIME.DOC, MIME.PPTX, MIME.PPT,
      MIME.EPUB, MIME.ZIP, MIME.TXT,
    ]),
    maxBytes: 50 * MB,
    folder:   'resources',
  },
  /** A user's profile picture: shown inline in the app, so only the three common web image types. */
  AVATAR: {
    allowed:  new Set([MIME.JPEG, MIME.PNG, MIME.WEBP]),
    maxBytes: 2 * MB,
    folder:   'avatars',
  },
  // ── Test Management (WS3): private like every file here (served only through authorised routes) ──
  /** A test's question paper: a PDF or images (scans, phone photos incl. HEIC). */
  TEST_PAPER: {
    allowed:  new Set([MIME.PDF, ...IMAGES]),
    maxBytes: 20 * MB,
    folder:   'tests/papers',
  },
  /** A student's answer pages (used from Phase 2): a PDF or images, phone photos included. */
  TEST_ANSWER: {
    allowed:  new Set([MIME.PDF, ...IMAGES]),
    maxBytes: 20 * MB,
    folder:   'tests/answers',
  },
  /** A test's marking guide / answer key: only Administrators, the subject's Head Coaches (and, Phase 3, its markers). */
  MARKING_GUIDE: {
    allowed:  new Set([MIME.PDF, ...IMAGES]),
    maxBytes: 20 * MB,
    folder:   'tests/guides',
  },
  // ── Competitions (owner 2026-12-08): private; viewers download only PUBLISHED resources' current files ──
  /** A competition resource's question paper or marking guide: PDF, Word, PowerPoint or PNG / JPEG images, 25 MB. */
  COMPETITION_RESOURCE: {
    allowed:  new Set([MIME.PDF, MIME.DOCX, MIME.DOC, MIME.PPTX, MIME.PNG, MIME.JPEG]),
    maxBytes: 25 * MB,
    folder:   'competitions/resources',
  },
  // Predefined e-mails (owner 2026-12-09): documents attached to an e-mail (sent as real attachments, so kept small).
  EMAIL_ATTACHMENT: {
    allowed:  new Set([MIME.PDF, MIME.DOCX, MIME.DOC, MIME.PPTX, MIME.PPT, ...IMAGES]),
    maxBytes: 10 * MB,
    folder:   'emails/attachments',
  },
  // Newsletters (owner 2026-12-10): photos in a newsletter. The page resizes and tints them before uploading.
  // The Gallery (owner 2027-01-02): photos on the public Gallery page.
  GALLERY_PHOTO: {
    allowed:  new Set([MIME.JPEG, MIME.PNG, MIME.WEBP]),
    maxBytes: 10 * MB,
    folder:   'gallery',
  },
  NEWSLETTER_IMAGE: {
    allowed:  new Set([MIME.JPEG, MIME.PNG, MIME.WEBP]),
    maxBytes: 5 * MB,
    folder:   'newsletters/images',
  },
  // December Camp (owner 2026-12-12): the signed parental release form, uploaded by the student (a scan or a phone photo).
  CAMP_CONSENT_FORM: {
    allowed:  new Set([MIME.PDF, ...IMAGES]),
    maxBytes: 10 * MB,
    folder:   'camps/consent-forms',
  },
  // Communication Groups (owner 2026-12-13): a group's picture, and the files members share in its discussion.
  GROUP_PICTURE: {
    allowed:  new Set([MIME.JPEG, MIME.PNG, MIME.WEBP]),
    maxBytes: 2 * MB,
    folder:   'groups/pictures',
  },
  GROUP_ATTACHMENT: {
    allowed:  new Set([MIME.PDF, ...IMAGES, MIME.DOCX, MIME.DOC, MIME.PPTX, MIME.PPT, MIME.TXT]),
    maxBytes: 10 * MB,
    folder:   'groups/attachments',
  },
};

/** Types a browser may display inline. Everything else is forced to download. */
export const INLINE_TYPES: ReadonlySet<string> = new Set([
  MIME.PDF, MIME.JPEG, MIME.PNG, MIME.WEBP, MIME.GIF,
]);

/** Largest limit across purposes — used as the multer hard cap. */
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(FILE_RULES).map((r) => r.maxBytes));
