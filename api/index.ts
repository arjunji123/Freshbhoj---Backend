import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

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
