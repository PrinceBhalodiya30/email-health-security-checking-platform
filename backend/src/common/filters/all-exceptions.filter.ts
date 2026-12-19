import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { getRequestId } from '../context/request-context';
import { pathOnly, scrubText } from '../logger/log-scrubber';
import { OperationalAlertService } from '../../infrastructure/monitoring/operational-alert.service';

export interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
  /** Stable machine-readable code (e.g. PROTECT_REQUIRED) when the exception supplied one. */
  code?: string;
  timestamp: string;
  path: string;
  /** Correlates this response with server logs and audit rows. */
  requestId?: string;
}

/**
 * Maps known Prisma request errors to safe HTTP responses. Messages are
 * deliberately generic: no column, constraint, or query details are returned.
 */
function mapPrismaError(
  exception: Prisma.PrismaClientKnownRequestError,
): { statusCode: number; error: string; message: string } | null {
  switch (exception.code) {
    case 'P2002': {
      const model = (exception.meta as { modelName?: unknown } | undefined)
        ?.modelName;
      return {
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message:
          model === 'domains'
            ? 'This domain is already registered or verified by another account.'
            : 'A record with these details already exists.',
      };
    }
    case 'P2025':
      return {
        statusCode: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        message: 'The requested resource was not found.',
      };
    case 'P2003':
      return {
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'The operation conflicts with related data.',
      };
    default:
      return null;
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(@Optional() private readonly alerts?: OperationalAlertService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = 'Internal Server Error';
    let message: string | string[] = 'An unexpected error occurred';
    let code: string | undefined;

    const prismaMapped =
      exception instanceof Prisma.PrismaClientKnownRequestError
        ? mapPrismaError(exception)
        : null;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
        error = exception.name;
      } else if (
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null
      ) {
        const resObj = exceptionResponse as Record<string, unknown>;
        if (
          typeof resObj.message === 'string' ||
          Array.isArray(resObj.message)
        ) {
          message = resObj.message as string | string[];
        } else {
          message = exception.message;
        }
        error =
          typeof resObj.error === 'string' ? resObj.error : exception.name;
        // Only a short UPPER_SNAKE_CASE token is forwarded, never arbitrary payload fields.
        if (
          typeof resObj.code === 'string' &&
          /^[A-Z][A-Z0-9_]{1,63}$/.test(resObj.code)
        ) {
          code = resObj.code;
        }
      }
    } else if (
      exception instanceof Prisma.PrismaClientKnownRequestError &&
      prismaMapped
    ) {
      const mapped = prismaMapped;
      statusCode = mapped.statusCode;
      error = mapped.error;
      message = mapped.message;
      this.logger.warn(
        `Prisma error ${exception.code} on ${request.method} ${request.url.split('?')[0]} mapped to ${statusCode}`,
      );
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url.split('?')[0]}: ${exception.message}`,
        exception.stack,
      );
    } else {
      this.logger.error(
        `Unhandled non-Error exception on ${request.method} ${request.url.split('?')[0]}`,
      );
    }

    if (exception instanceof HttpException && Number(statusCode) >= 500) {
      this.logger.error(
        `HTTP ${statusCode} on ${request.method} ${request.url.split('?')[0]}: ${exception.message}`,
        exception.stack,
      );
    }

    if (Number(statusCode) >= 500 && this.alerts) {
      const name = exception instanceof Error ? exception.name : 'NonError';
      // Route + error class only: no query string, body or user data in the alert.
      const route = request.url.split('?')[0];
      void this.alerts.send({
        severity: 'critical',
        title: 'API 5xx error',
        detail: `${statusCode} ${request.method} ${route} (${name})`,
        dedupKey: `${request.method} ${route} ${name}`,
      });
    }

    const requestId = getRequestId();
    const body: ErrorResponseBody = {
      statusCode,
      error,
      // Never echo secret-shaped text or the query string (it can carry tokens).
      message: Array.isArray(message)
        ? message.map(scrubText)
        : scrubText(message),
      ...(code ? { code } : {}),
      timestamp: new Date().toISOString(),
      path: pathOnly(request.url),
      ...(requestId ? { requestId } : {}),
    };

    response.status(statusCode).json(body);
  }
}
