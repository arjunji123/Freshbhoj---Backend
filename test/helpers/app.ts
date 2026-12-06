import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { PrismaService } from '../../src/prisma/prisma.service';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  /** supertest agent bound to the in-process HTTP server */
  http: () => ReturnType<typeof request>;
  /** Count Prisma operations executed while `fn` runs (proxy for DB round-trips / N+1 detection). */
  countQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: number }>;
  close(): Promise<void>;
}

/** Boots the real AppModule exactly like main.ts (configureApp), against the throwaway test DB. */
export async function bootApp(): Promise<TestApp> {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication(undefined, { logger: process.env.TEST_VERBOSE ? undefined : ['error'] });
  configureApp(app);
  await app.listen(0, '127.0.0.1'); // real listening socket: supertest per-request listen() breaks under concurrency
  const base = await app.getUrl();
  const prisma = app.get(PrismaService);
  let counter = 0;
  (prisma as any).$use(async (params: any, next: any) => {
    counter++;
    return next(params);
  });
  return {
    app,
    prisma,
    http: () => request(base) as any,
    async countQueries(fn) {
      const before = counter;
      const result = await fn();
      return { result, queries: counter - before };
    },
    close: () => app.close(),
  };
}
