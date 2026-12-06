import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { initSentry } from '../src/telemetry/sentry';

initSentry(); // no-op unless SENTRY_DSN is set

// `functions` in vercel.json cannot be combined with `builds`, so the longer
// timeout (AI draft / Bhoju replies can take 5-20s) is set on the function itself.
export const config = { maxDuration: 30 };

let appInstance: any;

export default async function bootstrap(req: any, res: any) {
  if (!appInstance) {
    const app = await NestFactory.create(AppModule);
    configureApp(app);

    await app.init();
    appInstance = app.getHttpAdapter().getInstance();
  }
  
  return appInstance(req, res);
}
