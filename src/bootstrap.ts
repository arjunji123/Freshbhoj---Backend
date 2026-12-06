import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import * as compression from 'compression';
import { StrictValidationPipe } from './common/pipes/strict-validation.pipe';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { RejectNullBytesInterceptor } from './common/interceptors/reject-null-bytes.interceptor';
import { perfMiddleware } from './common/perf/request-perf';
import { HttpCacheInterceptor, weakEtag } from './common/http/http-cache';
import { MediaUrlInterceptor } from './common/interceptors/media-url.interceptor';
import { Reflector } from '@nestjs/core';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';

/**
 * The ONE place the HTTP app is configured. Both the standalone server
 * (src/main.ts) and the Vercel serverless entry (api/index.ts) call this, so
 * they can never drift again (the serverless entry used to skip the response
 * envelope, the exception filter and implicit query-param conversion).
 */
export function configureApp(app: INestApplication): { apiPrefix: string } {
  const configService = app.get(ConfigService);
  const apiPrefix = configService.get<string>('API_PREFIX', 'api/v1');
  const allowedOrigins = (configService.get<string>('ALLOWED_ORIGINS', '') || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(perfMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdnjs.cloudflare.com'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://cdnjs.cloudflare.com', 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https://cdnjs.cloudflare.com'],
        },
      },
    }),
  );
  const compMethod = (compression as any).default || compression;
  app.use(compMethod());

  // Weak ETags over the body minus the envelope timestamp, so unchanged data answers a bodiless 304.
  // PERF_BASELINE=true switches the HTTP perf layer (ETag/Cache-Control/media enrichment) off for A/B measurements.
  const perfLayer = process.env.PERF_BASELINE !== 'true';
  if (perfLayer) (app.getHttpAdapter().getInstance() as any).set?.('etag', weakEtag);

  app.enableCors({
    origin: allowedOrigins.length ? allowedOrigins : true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    // Let browsers/apps read the validators + debugging timings, and cache the preflight for a day.
    exposedHeaders: ['ETag', 'Cache-Control', 'Server-Timing', 'X-Query-Count', 'Retry-After'],
    maxAge: 86400,
  });

  app.setGlobalPrefix(apiPrefix);

  app.useGlobalPipes(
    new StrictValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(
    new RejectNullBytesInterceptor(),
    new LoggingInterceptor(),
    ...(perfLayer ? [new HttpCacheInterceptor(app.get(Reflector)), new MediaUrlInterceptor()] : []),
    new TransformInterceptor(),
  );

  // No-op when NODE_ENV=production.
  // Lazy: @nestjs/swagger costs ~190 ms to load, and production never serves the docs.
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true') (require('./swagger') as typeof import('./swagger')).setupSwagger(app, apiPrefix);

  return { apiPrefix };
}
