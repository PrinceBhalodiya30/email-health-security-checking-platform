import {
  ArgumentsHost,
  ConflictException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { runWithRequestContext } from '../context/request-context';
import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown, url = '/api/x') {
  const json = jest.fn<undefined, [Record<string, unknown>]>();
  const status = jest.fn<{ json: typeof json }, [number]>(() => ({
    json,
  }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ method: 'POST', url }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return {
    status: status.mock.calls[0][0],
    body: json.mock.calls[0][0],
  };
}

function prismaError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`name`) domains_verified_name_key',
    { code, clientVersion: 'test', meta },
  );
}

describe('AllExceptionsFilter', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('includes the request id in the error body and keeps the query out of logs', () => {
    const { body } = runWithRequestContext(
      { requestId: 'req-42', correlationId: 'req-42' },
      () => run(new Error('boom'), '/api/auth/verify?token=SECRET123'),
    );
    expect(body.requestId).toBe('req-42');
    const logged = errorSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join(' ');
    expect(logged).toContain('/api/auth/verify');
    expect(logged).not.toContain('SECRET123');
  });

  it('scrubs secret-shaped text and the query string from the response body', () => {
    const { body } = run(
      new HttpException(
        'down postgresql://u:HUNTER2@h/x Bearer abc.def',
        HttpStatus.INTERNAL_SERVER_ERROR,
      ),
      '/api/auth/verify?token=QUERYSECRET',
    );
    const text = JSON.stringify(body);
    expect(text).not.toContain('HUNTER2');
    expect(text).not.toContain('abc.def');
    expect(text).not.toContain('QUERYSECRET');
    expect(body.path).toBe('/api/auth/verify');
  });

  it('maps P2002 on domains to a domain-specific 409 without leaking constraints', () => {
    const { status, body } = run(
      prismaError('P2002', { modelName: 'domains' }),
    );
    expect(status).toBe(409);
    expect(body.message).toMatch(/domain is already registered/i);
    expect(JSON.stringify(body)).not.toMatch(/domains_verified_name_key|name`/);
  });

  it('maps P2002 on other models to a generic 409', () => {
    const { status, body } = run(prismaError('P2002', { modelName: 'users' }));
    expect(status).toBe(409);
    expect(body.message).toBe('A record with these details already exists.');
  });

  it('maps P2025 to 404 and P2003 to 409', () => {
    expect(run(prismaError('P2025')).status).toBe(404);
    const fk = run(prismaError('P2003', { field_name: 'secret_fk' }));
    expect(fk.status).toBe(409);
    expect(JSON.stringify(fk.body)).not.toContain('secret_fk');
  });

  it('keeps unknown Prisma codes as 500 with no internals', () => {
    const { status, body } = run(prismaError('P2034'));
    expect(status).toBe(500);
    expect(body.message).toBe('An unexpected error occurred');
    expect(JSON.stringify(body)).not.toContain('domains_verified_name_key');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('keeps unknown errors as 500 without stack or message leakage', () => {
    const { status, body } = run(new Error('password=hunter2 at db'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(body).not.toHaveProperty('stack');
  });

  it('preserves a machine-readable error code from HttpExceptions', () => {
    const { status, body } = run(
      new HttpException(
        {
          statusCode: 402,
          error: 'Payment Required',
          message: 'Upgrade this workspace.',
          code: 'PROTECT_REQUIRED',
        },
        HttpStatus.PAYMENT_REQUIRED,
      ),
    );
    expect(status).toBe(402);
    expect(body.code).toBe('PROTECT_REQUIRED');
    expect(body.message).toBe('Upgrade this workspace.');
  });

  it('drops codes that are not short UPPER_SNAKE tokens and other payload fields', () => {
    const { body } = run(
      new HttpException(
        { message: 'x', code: 'select * from users', secret: 's3' },
        HttpStatus.BAD_REQUEST,
      ),
    );
    expect(body).not.toHaveProperty('code');
    expect(body).not.toHaveProperty('secret');
  });

  it('omits code when the exception has none', () => {
    const { body } = run(new ConflictException('dup'));
    expect(body).not.toHaveProperty('code');
  });

  it('passes HttpExceptions through and does not log 4xx', () => {
    const { status, body } = run(new ConflictException('dup'));
    expect(status).toBe(409);
    expect(body.message).toBe('dup');
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs 5xx HttpExceptions', () => {
    const { status } = run(
      new HttpException('down', HttpStatus.SERVICE_UNAVAILABLE),
    );
    expect(status).toBe(503);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
