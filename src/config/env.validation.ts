/**
 * Environment validation.
 *
 * Runs once at startup (ConfigModule `validate` hook). The application refuses
 * to boot when a required variable is missing or unsafe, instead of failing
 * later at request time.
 */
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUrl,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

/** An empty value (`KEY=` in .env) means "not set". */
const emptyToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/**
 * Trims a value and removes quotes wrapped around all of it. Hosting
 * dashboards (Render, …) keep quotes literally, unlike .env files, so a value
 * pasted from .env as `"Name <a@b.org>"` would otherwise be sent with them.
 */
const unquoted = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  let v = value.trim();
  while (/^(["'“‘]).*(["'”’])$/s.test(v) && v.length >= 2) v = v.slice(1, -1).trim();
  return v === '' ? undefined : v;
};

/** "Name <address@domain>" or "address@domain" — what Resend accepts as a sender. */
export const SENDER_FORMAT = /^(?:[^<>"\r\n]+\s<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/;

export enum NodeEnv {
  Development = 'development',
  Test        = 'test',
  Production  = 'production',
}

export enum StorageDriverName {
  Local = 'local',
  S3    = 's3',
}

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 3000;

  @IsString()
  DATABASE_URL: string;

  /** HMAC secret for access tokens. At least 32 characters. */
  @IsString()
  @MinLength(32, { message: 'JWT_SECRET must be at least 32 characters.' })
  JWT_SECRET: string;

  /** Access-token lifetime in seconds (default 15 minutes). */
  @Type(() => Number)
  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL_SECONDS = 900;

  /** Refresh-token lifetime in days (default 30). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  REFRESH_TOKEN_TTL_DAYS = 30;

  /** Comma-separated list of browser origins allowed by CORS. */
  @IsOptional()
  @IsString()
  CORS_ORIGINS?: string;

  /** Public URL of the frontend; used to build links in e-mails. */
  @IsOptional()
  @IsUrl({ require_tld: false, require_protocol: true })
  APP_URL?: string;

  /**
   * Public URL of this API, without /api/v1 (e.g. https://api.rwandaolympiadfoundation.org). Optional: when set, e-mails
   * to news subscribers announce RFC 8058 one-click unsubscribe (List-Unsubscribe-Post) to
   * <API_PUBLIC_URL>/api/v1/public/unsubscribe/one-click; without it they link to the frontend's /unsubscribe page only.
   */
  @IsOptional()
  @IsUrl({ require_tld: false, require_protocol: true })
  API_PUBLIC_URL?: string;

  /** IANA time zone for wall-clock dates (report and audit-log date filters). Default Africa/Kigali. */
  @IsOptional()
  @IsTimeZone()
  APP_TIMEZONE?: string;

  // ── Storage ────────────────────────────────────────────────────────────────
  @IsEnum(StorageDriverName)
  STORAGE_DRIVER: StorageDriverName = StorageDriverName.Local;

  @IsOptional()
  @IsString()
  UPLOAD_DIR?: string;

  @IsOptional() @IsString() S3_BUCKET?: string;
  @IsOptional() @IsString() S3_REGION?: string;
  @IsOptional() @IsString() S3_ENDPOINT?: string;
  @IsOptional() @IsString() S3_ACCESS_KEY_ID?: string;
  @IsOptional() @IsString() S3_SECRET_ACCESS_KEY?: string;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  S3_FORCE_PATH_STYLE?: boolean;

  // ── E-mail ─────────────────────────────────────────────────────────────────
  // Delivered through Resend (https://resend.com). See docs/EMAIL.md.
  /** Resend API key ("re_…"). Without it e-mails are only logged (dry run, not allowed in production). */
  @IsOptional() @Transform(unquoted) @IsString() RESEND_API_KEY?: string;
  /** Sender, e.g. "Rwanda Olympiad Foundation <info@rwandaolympiadfoundation.org>". Its domain must be verified in Resend. */
  @IsOptional() @Transform(unquoted) @IsString()
  @Matches(SENDER_FORMAT, { message: 'EMAIL_FROM must look like "Name <address@domain>" or "address@domain" (e.g. Rwanda Olympiad Foundation <info@rwandaolympiadfoundation.org>).' })
  EMAIL_FROM?: string;
  /** Address replies go to (defaults to the EMAIL_FROM address). */
  @IsOptional() @Transform(unquoted) @IsEmail() EMAIL_REPLY_TO?: string;
  /** Testing safeguard: deliver EVERY e-mail to this address instead of the real recipient. */
  @IsOptional() @Transform(unquoted) @IsEmail() EMAIL_REDIRECT_TO?: string;
  @IsOptional() @Type(() => Number) @IsInt() EMAIL_BATCH_SIZE?: number;
  /** Most e-mails sent per second (Resend's default account limit is 2). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) EMAIL_MAX_PER_SECOND?: number;
  /**
   * STAGING ONLY: "true" sends no e-mail at all, even with a key (messages are logged; a warning at every start).
   * Lets a staging service run with NODE_ENV=production on a copy of real data without a Resend key. Never in production.
   */
  @IsOptional() @Transform(unquoted) @IsIn(['true', 'false']) EMAIL_DRY_RUN?: string;

  /**
   * "true" only once the deployment's client address is verified to be the visitor's own (operations/CLIENT-IP-VERIFICATION.md):
   * enables the sign-in "known address" exemption. Default off (behind a shared proxy address it would cover attackers too).
   */
  @IsOptional() @Transform(unquoted) @IsIn(['true', 'false']) SIGNIN_TRUSTED_CLIENT_ADDRESS?: string;

  /** Proxy hops in front of the API (default 1); "false" when clients connect directly. */
  @IsOptional()
  @IsString()
  TRUST_PROXY?: string;

  /** Largest accepted request body in MB (uploads); default 100. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1024)
  MAX_UPLOAD_REQUEST_MB?: number;

  /** Set to "false" to stop the in-process background workers on this instance. */
  @IsOptional()
  @IsString()
  WORKERS_ENABLED?: string;

  // ── Phase 1 role flags (off by default; each switch-on separately approved) ─
  /** "true" lets administrators assign the TEACHER role. */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'TEACHERS_ENABLED must be "true" or "false".' })
  TEACHERS_ENABLED?: string;

  /** "true" turns on question-level marking (design Rev 5.2); off by default. */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'QUESTION_MARKING_ENABLED must be "true" or "false".' })
  QUESTION_MARKING_ENABLED?: string;

  /** "false" brings back the approval step for marks; on when unset (owner 2026-11-30: no approval, auto-approve.ts). */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'MARKS_AUTO_APPROVE must be "true" or "false".' })
  MARKS_AUTO_APPROVE?: string;

  // ── Google Workspace integration (2027-01; docs/google-workspace/SETUP.md) ─
  /** "true" turns the integration on (off by default). */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'GOOGLE_WORKSPACE_ENABLED must be "true" or "false".' })
  GOOGLE_WORKSPACE_ENABLED?: string;

  /** The service account JSON key, base64-encoded (a Render secret; never in the repository or the frontend). */
  @IsOptional()
  @Matches(/^[A-Za-z0-9+/=\s]*$/, { message: 'GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 must be base64.' })
  GOOGLE_SERVICE_ACCOUNT_KEY_BASE64?: string;

  /** "true" only after ROF's legal and data-protection review: lets a production instance put real student data into Google. */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED must be "true" or "false".' })
  GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED?: string;

  /** Shared secret of the optional Apps Script change notice (HMAC-SHA256; at least 32 characters). */
  @IsOptional()
  @MinLength(32, { message: 'GOOGLE_SHEETS_NOTIFY_SECRET must be at least 32 characters.' })
  GOOGLE_SHEETS_NOTIFY_SECRET?: string;

  /** The ROF Workspace domain whose editors Google identifies reliably (default rwandaolympiadfoundation.org). */
  @IsOptional()
  @IsString()
  GOOGLE_VERIFIED_EDITOR_DOMAIN?: string;

  /** "true" lets administrators assign the HEAD_COACH role. */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'HEAD_COACHES_ENABLED must be "true" or "false".' })
  HEAD_COACHES_ENABLED?: string;

  /**
   * "true" closes the ADMIN-creation gap once a Super Admin exists (plan §8.3):
   * ADMIN can no longer manage ADMIN / SUPER_ADMIN accounts. Off by default;
   * with no active Super Admin it is not enforced (fail-safe, error logged).
   */
  @IsOptional()
  @Matches(/^(true|false)$/, { message: 'SUPER_ADMIN_BOUNDARY_ENABLED must be "true" or "false".' })
  SUPER_ADMIN_BOUNDARY_ENABLED?: string;

  // ── Rate limiting ──────────────────────────────────────────────────────────
  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT = 120;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_TTL_SECONDS = 60;

  /** Per-address ceiling over all requests a minute (signed-in users have their own THROTTLE_LIMIT budget each). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_IP_LIMIT = 3000;
}

export function validateEnv(config: Record<string, unknown>) {
  const env = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: false,
    exposeDefaultValues:      true,
  });

  const errors = validateSync(env, { skipMissingProperties: false });
  const messages = errors.flatMap((e) => Object.values(e.constraints ?? {}));

  if (env.NODE_ENV === NodeEnv.Production) {
    const emailDryRun = env.EMAIL_DRY_RUN === 'true';   // staging: no e-mail key needed, nothing is sent
    if (!env.RESEND_API_KEY && !emailDryRun) {
      messages.push('RESEND_API_KEY is required in production (e-mail would otherwise be silently dropped).');
    }
    if (!env.EMAIL_FROM && !emailDryRun) {
      messages.push('EMAIL_FROM is required in production (a sender on a domain verified in Resend).');
    }
    if (!env.APP_URL) {
      messages.push('APP_URL is required in production (password-reset and activation links point to it).');
    }
    if (!env.CORS_ORIGINS) {
      messages.push('CORS_ORIGINS is required in production.');
    }
  }
  if (env.STORAGE_DRIVER === StorageDriverName.S3 && !env.S3_BUCKET) {
    messages.push('S3_BUCKET is required when STORAGE_DRIVER=s3.');
  }

  if (messages.length > 0) {
    throw new Error(`Invalid environment configuration:\n  - ${messages.join('\n  - ')}`);
  }

  // Return the original record merged with typed defaults so ConfigService
  // still exposes every variable (including ones this class doesn't declare).
  return { ...config, ...env };
}
