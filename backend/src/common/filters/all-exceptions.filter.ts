import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

export interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
  timestamp: string;
  path: string;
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

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = 'Internal Server Error';
    let message: string | string[] = 'An unexpected error occurred';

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
        `Prisma error ${exception.code} on ${request.method} ${request.url} mapped to ${statusCode}`,
      );
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled error on ${request.method} ${request.url}: ${exception.message}`,
        exception.stack,
      );
    } else {
      this.logger.error(
        `Unhandled non-Error exception on ${request.method} ${request.url}`,
      );
    }

    if (exception instanceof HttpException && statusCode >= 500) {
      this.logger.error(
        `HTTP ${statusCode} on ${request.method} ${request.url}: ${exception.message}`,
        exception.stack,
      );
    }

    const body: ErrorResponseBody = {
      statusCode,
      error,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    response.status(statusCode).json(body);
  }
}
