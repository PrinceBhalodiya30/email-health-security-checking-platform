import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import pino, { LoggerOptions } from 'pino';
import { getRequestContext, getRequestId } from '../context/request-context';
import { redactDeep } from '../security/redaction';
import { pathOnly } from './log-scrubber';

export type ProcessType = 'api' | 'worker';

export type LogLevelName =
  'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export const LOG_LEVELS: readonly LogLevelName[] = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
];

/** Object keys whose values are never written, at the top level or up to two levels deep. */
const SECRET_KEYS = [
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'clientSecret',
  'apiKey',
  'magicLink',
  'tokenHash',
  'token_ciphertext',
  'token_iv',
  'token_tag',
  'authorization',
  'cookie',
  'DATABASE_URL',
  'REDIS_URL',
  'SMTP_PASS',
  'ip',
  'remoteAddress',
  'email',
] as const;

export const REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
  ...SECRET_KEYS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]),
];

export const REDACT_CENSOR = '[Redacted]';

export interface LoggingOptionsInput {
  process: ProcessType;
  nodeEnv: string;
  level?: string;
  /** Returns the HMAC of an IP; absent when no secret is configured. */
  hashIp?: (ip: string) => string | null;
  /** Force JSON even in development (used by tests). */
  forceJson?: boolean;
}

export function resolveLogLevel(nodeEnv: string, level?: string): LogLevelName {
  if (level && (LOG_LEVELS as readonly string[]).includes(level)) {
    return level as LogLevelName;
  }
  if (nodeEnv === 'test') return 'silent';
  return nodeEnv === 'production' ? 'info' : 'debug';
}

const HEALTH_PATH = /^\/api\/(health|ready)(\/|$)/;

interface SerializedReq {
  id?: unknown;
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
}

interface RequestWithExtras extends IncomingMessage {
  authUser?: { userId?: string };
  route?: { path?: string };
  ip?: string;
}

function requestProps(
  req: RequestWithExtras,
  hashIp?: (ip: string) => string | null,
): Record<string, unknown> {
  return {
    ...(req.route?.path ? { route: req.route.path } : {}),
    ...(req.authUser?.userId ? { userId: req.authUser.userId } : {}),
    ...(req.ip && hashIp ? { ipHash: hashIp(req.ip) } : {}),
  };
}

/**
 * Keys the pino serializers own (raw HTTP objects). `err` is deliberately NOT
 * skipped: pino derives the log message from the raw `err.message` before any
 * serializer runs, so errors must already be expanded and scrubbed here.
 */
const SERIALIZER_KEYS: ReadonlySet<string> = new Set(['req', 'res']);

/** Deep redaction of one logger argument (string, object or error). */
function sanitizeLogArg(arg: unknown): unknown {
  return redactDeep(arg, { logMode: true, skipKeys: SERIALIZER_KEYS });
}

/** Pino options shared by the API (with pino-http) and the worker. */
export function buildLoggerOptions(
  input: LoggingOptionsInput,
): LoggerOptions & Record<string, unknown> {
  const level = resolveLogLevel(input.nodeEnv, input.level);
  const pretty =
    !input.forceJson &&
    input.nodeEnv === 'development' &&
    Boolean(process.stdout.isTTY);

  return {
    level,
    messageKey: 'message',
    base: { process: input.process },
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    // `formatters.level` is rejected by pino when a transport is configured.
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              singleLine: true,
              translateTime: 'SYS:HH:MM:ss.l',
              ignore: 'pid,hostname,process',
              messageKey: 'message',
            },
          },
        }
      : {
          formatters: {
            level: (label: string) => ({ level: label.toUpperCase() }),
          },
        }),
    // The "LogContext enricher": every line, including plain Nest `Logger`
    // calls, carries the request / job ids.
    mixin: () => {
      const ctx = getRequestContext();
      return ctx
        ? {
            requestId: ctx.requestId,
            correlationId: ctx.correlationId,
            ...(ctx.jobId ? { jobId: ctx.jobId } : {}),
            ...(ctx.queue ? { queue: ctx.queue } : {}),
            ...(ctx.attempt ? { attempt: ctx.attempt } : {}),
          }
        : {};
    },
    redact: { paths: REDACT_PATHS, censor: REDACT_CENSOR },
    hooks: {
      logMethod(args, method) {
        // Deep pass: secret keys at any depth, secret-shaped substrings in
        // every string, error causes/props. Runs before the serializers.
        const scrubbed = args.map(sanitizeLogArg) as unknown as Parameters<
          typeof method
        >;
        method.apply(this, scrubbed);
      },
    },
    serializers: {
      // Allowlist: no headers, body, cookies or remote address by construction.
      req: (req: SerializedReq) => ({
        id: req.id,
        method: req.method,
        path: pathOnly(req.url),
        userAgent: req.headers?.['user-agent'],
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      // Expands the error (cause, enumerable props such as SDK `config` /
      // `response`) and deep-redacts the result.
      err: (err: unknown) =>
        redactDeep(pino.stdSerializers.err(err as Error), { logMode: true }),
    },
    // pino-http options (ignored by plain pino).
    genReqId: () => getRequestId() ?? randomUUID(),
    customLogLevel: (
      _req: IncomingMessage,
      res: ServerResponse,
      err?: Error,
    ) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    customSuccessMessage: (req: IncomingMessage, res: ServerResponse) =>
      `${req.method ?? ''} ${pathOnly(req.url)} ${res.statusCode}`,
    customErrorMessage: (req: IncomingMessage, res: ServerResponse) =>
      `${req.method ?? ''} ${pathOnly(req.url)} ${res.statusCode} failed`,
    // Response-time props go through the *Object hooks, not `customProps`:
    // pino-http applies `customProps` to both the request logger and the final
    // line, which would duplicate every key in the JSON output.
    customSuccessObject: (
      req: IncomingMessage,
      _res: ServerResponse,
      val: Record<string, unknown>,
    ) => ({ ...val, ...requestProps(req, input.hashIp) }),
    customErrorObject: (
      req: IncomingMessage,
      _res: ServerResponse,
      _err: Error,
      val: Record<string, unknown>,
    ) => ({ ...val, ...requestProps(req, input.hashIp) }),
    autoLogging: {
      ignore: (req: IncomingMessage) => HEALTH_PATH.test(pathOnly(req.url)),
    },
  };
}
