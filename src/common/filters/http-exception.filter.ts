import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { captureServerError } from '../../telemetry/sentry';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errors: any = null;
    let logMessage = '';
    /**
     * Extra fields an exception chose to carry, e.g. the cart's
     * `{ code: 'CART_KITCHEN_CONFLICT', existingKitchen }`. Without passing
     * these through, the client can only see the status code and has no way to
     * tell one 409 from another.
     */
    let details: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object') {
        const { message: rawMessage, statusCode, error, ...rest } = exceptionResponse as any;
        message = rawMessage || message;
        if (Array.isArray(rawMessage)) {
          errors = rawMessage;
          message = 'Validation failed';
        }
        details = rest;
      }
    } else if (exception instanceof Error) {
      const e = exception as any;
      const httpLike = Number(e.status ?? e.statusCode);
      if (e.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        message = 'That record already exists.';
      } else if (e.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        message = 'Record not found.';
      } else if (e.code === 'P2003') {
        status = HttpStatus.CONFLICT;
        message = 'This record is referenced by something else or points to something that does not exist.';
      } else if (e.code === 'LIMIT_FILE_SIZE') {
        status = HttpStatus.PAYLOAD_TOO_LARGE;
        message = 'File is too large.';
      } else if (httpLike >= 400 && httpLike < 500) {
        // body-parser / multer errors (malformed JSON, payload too large...)
        status = httpLike;
        message = e.type === 'entity.parse.failed' ? 'Malformed JSON body.' : (e.message || 'Bad request');
      }
      // Anything else is a genuine 500: never leak Prisma/stack internals to the client.
      if (status >= 500) logMessage = exception.message;
    }

    // Log server errors
    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} → ${status}: ${logMessage || message}`,
        exception instanceof Error ? exception.stack : '',
      );
      captureServerError(exception, { method: request.method, route: (request as any).route?.path ?? request.url, status });
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      message,
      errors,
      ...details,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
