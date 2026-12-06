import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import * as compression from 'compression';
import { setupSwagger } from './swagger';
import { StrictValidationPipe } from './common/pipes/strict-validation.pipe';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { RejectNullBytesInterceptor } from './common/interceptors/reject-null-bytes.interceptor';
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

  app.enableCors({
    origin: allowedOrigins.length ? allowedOrigins : true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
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
  app.useGlobalInterceptors(new RejectNullBytesInterceptor(), new LoggingInterceptor(), new TransformInterceptor());

  // No-op when NODE_ENV=production.
  setupSwagger(app, apiPrefix);

  return { apiPrefix };
}
