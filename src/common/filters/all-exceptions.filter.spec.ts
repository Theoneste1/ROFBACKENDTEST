import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  HttpException,
  UnauthorizedException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { MulterError } from 'multer';
import { AllExceptionsFilter, PLAIN } from './all-exceptions.filter.js';
import { AppError } from '../errors/app-error.js';
import { Prisma } from '../../generated/prisma/client.js';

function makeHost(headersSent = false) {
  const res = {
    headersSent,
    status:    vi.fn(),
    json:      vi.fn(),
    end:       vi.fn(),
    setHeader: vi.fn(),
  };
  res.status.mockReturnValue(res);
  const req = { id: 'req-1', method: 'GET', originalUrl: '/api/v1/things' };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { host, res };
}

function run(exception: unknown) {
  const { host, res } = makeHost();
  new AllExceptionsFilter().catch(exception, host);
  return { status: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0], res };
}

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('msg', { code, clientVersion: 'x', meta });

describe('AllExceptionsFilter', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('wraps a standard HttpException with request context', () => {
    const { status, body } = run(new NotFoundException('Assignment not found.'));
    expect(status).toBe(404);
    expect(body).toMatchObject({
      statusCode: 404,
      error:      'Not Found',
      code:       'NOT_FOUND',
      message:    'Assignment not found.',
      requestId:  'req-1',
      path:       '/api/v1/things',
    });
    expect(typeof body.timestamp).toBe('string');
  });

  it('maps a 403 to FORBIDDEN', () => {
    expect(run(new ForbiddenException()).body).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('passes an AppError code, message and details through', () => {
    const { status, body } = run(
      new AppError(HttpStatus.CONFLICT, 'INVALID_STATE_TRANSITION', 'Nope.', { currentStatus: 'DRAFT' }),
    );
    expect(status).toBe(409);
    expect(body).toMatchObject({
      statusCode: 409,
      error:      'Conflict',
      code:       'INVALID_STATE_TRANSITION',
      message:    'Nope.',
      details:    { currentStatus: 'DRAFT' },
    });
  });

  it('passes field errors keyed by path through as `errors` (competitions form, 422)', () => {
    const err = new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'VALIDATION_FAILED', 'Check the form.');
    (err.getResponse() as Record<string, unknown>).errors = { 'headTeacher.phone': 'Enter a Rwanda number.' };
    const { status, body } = run(err);
    expect(status).toBe(422);
    expect(body).toMatchObject({ code: 'VALIDATION_FAILED', errors: { 'headTeacher.phone': 'Enter a Rwanda number.' } });
    expect(run(new AppError(HttpStatus.CONFLICT, 'X', 'Y')).body).not.toHaveProperty('errors');
  });

  it('omits details when an AppError has none', () => {
    const { body } = run(new AppError(HttpStatus.BAD_REQUEST, 'NO_CHANGES', 'Nothing.'));
    expect(body).not.toHaveProperty('details');
  });

  it('turns ValidationPipe message arrays into VALIDATION_FAILED', () => {
    const { status, body } = run(new BadRequestException(['email must be an email', 'name is too short']));
    expect(status).toBe(400);
    expect(body).toMatchObject({
      code:    'VALIDATION_FAILED',
      // The first problem in plain words, and how many more; the raw messages stay in details for the form fields.
      message: 'Email must be a valid e-mail address (like name@example.com). (and 1 more problem — check the form)',
      details: ['email must be an email', 'name is too short'],
    });
  });

  it('maps Prisma P2002 to 409 DUPLICATE with the fields', () => {
    const { status, body } = run(prismaError('P2002', { target: ['email'] }));
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'DUPLICATE', details: { fields: ['email'] } });
  });

  it('maps Prisma P2025 to 404 NOT_FOUND', () => {
    const { status, body } = run(prismaError('P2025'));
    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'NOT_FOUND', message: PLAIN.notFound });
  });

  it('maps Prisma P2003 to 409 REFERENCE_CONSTRAINT', () => {
    expect(run(prismaError('P2003')).body).toMatchObject({ statusCode: 409, code: 'REFERENCE_CONSTRAINT' });
  });

  it('maps Prisma P2028 (no connection within the transaction wait) to 503 DATABASE_BUSY with Retry-After', () => {
    const { status, body, res } = run(prismaError('P2028'));
    expect(status).toBe(503);
    expect(body).toMatchObject({ statusCode: 503, code: 'DATABASE_BUSY' });
    expect(body.message).toMatch(/Nothing was changed/);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '2');
  });

  it('maps unknown Prisma codes to a generic 500', () => {
    const { status, body } = run(prismaError('P1001'));
    expect(status).toBe(500);
    expect(body).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(body.message).not.toContain('msg');
  });

  it('maps MulterError LIMIT_FILE_SIZE to 413 FILE_TOO_LARGE', () => {
    const { status, body } = run(new MulterError('LIMIT_FILE_SIZE', 'file'));
    expect(status).toBe(413);
    expect(body).toMatchObject({ code: 'FILE_TOO_LARGE' });
  });

  it('maps other MulterErrors to 400 UPLOAD_REJECTED', () => {
    const { status, body } = run(new MulterError('LIMIT_UNEXPECTED_FILE', 'other'));
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'UPLOAD_REJECTED' });
  });

  it('maps the M10 affiliation triggers to 409 with their code, never echoing the database message (it names the student)', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const one = run(new Error('ERROR: AFFILIATION_ONE_CURRENT: student stu-123 has 2 current school claims'));
    expect(one.status).toBe(409);
    expect(one.body).toMatchObject({ statusCode: 409, code: 'AFFILIATION_ONE_CURRENT' });
    const mismatch = run(new Prisma.PrismaClientKnownRequestError('AFFILIATION_SCHOOL_MISMATCH: the current school claim of student stu-123 is not for the school of the student', { code: 'P2010', clientVersion: 'x' }));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toMatchObject({ code: 'AFFILIATION_SCHOOL_MISMATCH' });
    expect(JSON.stringify([one.body, mismatch.body])).not.toContain('stu-123');
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(2);
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it('returns a generic 500 for unknown errors without leaking the message', () => {
    const { status, body } = run(new Error('password=hunter2 at db.internal:5432'));
    expect(status).toBe(500);
    expect(body).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR', message: PLAIN.internal });
    expect(PLAIN.internal).toMatch(/try again.*reference/);
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('logs server errors but not client errors', () => {
    run(new Error('boom'));
    expect(Logger.prototype.error).toHaveBeenCalledOnce();
    run(new NotFoundException());
    expect(Logger.prototype.error).toHaveBeenCalledOnce();
  });

  it('handles non-Error throwables', () => {
    expect(run('a string').status).toBe(500);
  });

  it('just ends the response when headers were already sent', () => {
    const { host, res } = makeHost(true);
    new AllExceptionsFilter().catch(new NotFoundException(), host);
    expect(res.end).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe('AllExceptionsFilter: plain words for the framework\'s own refusals (owner 2026-11-22)', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('an unknown route: NOT_FOUND (code unchanged) in plain words, never "Cannot GET /api/…"', () => {
    const { status, body } = run(new NotFoundException('Cannot GET /api/v1/nothing'));
    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'NOT_FOUND', message: PLAIN.routeNotFound });
  });

  it('a malformed id in the address: BAD_REQUEST (code unchanged) in plain words, never "Validation failed (uuid is expected)"', () => {
    const { status, body } = run(new BadRequestException('Validation failed (uuid is expected)'));
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'BAD_REQUEST', message: PLAIN.invalidId });
  });

  it('the default 401 / 403 / 429 texts are rewritten; our own messages are kept', () => {
    expect(run(new UnauthorizedException()).body).toMatchObject({ message: PLAIN.unauthorized });
    expect(run(new ForbiddenException()).body).toMatchObject({ message: PLAIN.forbidden });
    expect(run(new HttpException('ThrottlerException: Too Many Requests', 429)).body).toMatchObject({ message: PLAIN.tooMany });
    expect(run(new AppError(HttpStatus.FORBIDDEN, 'PERMISSION_REQUIRED', 'You do not have permission to do this.')).body)
      .toMatchObject({ code: 'PERMISSION_REQUIRED', message: 'You do not have permission to do this.' });
  });

  it('a body that is not JSON is a 400 the user can act on, not a server failure', () => {
    const err = Object.assign(new SyntaxError('Unexpected token } in JSON at position 3'), { type: 'entity.parse.failed', status: 400 });
    const { status, body } = run(err);
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'INVALID_JSON', message: PLAIN.badJson });
    expect(JSON.stringify(body)).not.toContain('Unexpected token');
  });

  it('upload problems say what to do', () => {
    expect(run(new MulterError('LIMIT_FILE_SIZE')).body).toMatchObject({ code: 'FILE_TOO_LARGE', message: PLAIN.fileTooLarge });
    expect(run(new MulterError('LIMIT_FILE_COUNT')).body).toMatchObject({ code: 'UPLOAD_REJECTED', message: PLAIN.tooManyFiles });
    expect(run(new MulterError('LIMIT_UNEXPECTED_FILE', 'avatar')).body).toMatchObject({ code: 'UPLOAD_REJECTED', message: PLAIN.unexpectedFile });
  });

  it('database refusals in plain words', () => {
    expect(run(prismaError('P2002', { target: ['email'] })).body).toMatchObject({ message: PLAIN.duplicate });
    expect(run(prismaError('P2003')).body).toMatchObject({ message: PLAIN.reference });
  });
});
