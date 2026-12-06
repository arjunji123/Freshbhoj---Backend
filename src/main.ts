import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { initSentry } from './telemetry/sentry';

// No-op unless SENTRY_DSN is set.
initSentry();

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: ['log', 'error', 'warn', 'debug'],
  });

  const configService = app.get(ConfigService);
  const port = configService.get<number>('PORT', 3000);
  const { apiPrefix } = configureApp(app);

  await app.listen(port);

  console.log(`
  ╔══════════════════════════════════════════════════╗
  ║           🍱 FreshBhoj Backend Server            ║
  ║──────────────────────────────────────────────────║
  ║  API     : http://localhost:${port}/${apiPrefix}
  ║  Swagger : ${process.env.NODE_ENV === 'production' ? 'disabled' : `http://localhost:${port}/swagger`}
  ║  Env     : ${configService.get('NODE_ENV', 'development').padEnd(38)}║
  ╚══════════════════════════════════════════════════╝
  `);
}

bootstrap();
