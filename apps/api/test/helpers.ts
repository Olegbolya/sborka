import { Writable } from 'node:stream';
import { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { beforeEach as _beforeEach } from 'vitest';
import { type INestApplication } from '@nestjs/common';
import { type Alert, Alerts, createLogger } from '@blokum/observability';
import { createDb, runMigrations, schema, type Db } from '@blokum/db';
import pg from 'pg';
import { createId } from '@blokum/schema';
import { type AppDeps } from '../src/app.module.js';
import { API_PREFIX, createApp } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type ApiConfig } from '../src/config.js';
import { type HealthProbes } from '../src/health/health.controller.js';
import type { IMediaQueue } from '../src/media/media-jobs.js';

export const TEST_BASE_URL = process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test';

/**
 * Call at the top of a describe block. Registers a beforeEach that skips tests when
 * PostgreSQL is not reachable. Call pg.skip() from beforeAll when ECONNREFUSED is caught.
 */
export function pgSkipGuard(): { skip(): void; readonly skipped: boolean } {
  let _skipped = false;
  _beforeEach(({ skip }) => { if (_skipped) skip(); });
  return { skip() { _skipped = true; }, get skipped() { return _skipped; } };
}

export const testConfig: ApiConfig = {
  port: 0,
  host: '127.0.0.1',
  version: 'test-1',
  databaseUrl: 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test',
  redisUrl: 'redis://127.0.0.1:6379/3',
  dataRoot: '/',
  allowedOrigins: ['http://localhost:3110'],
  smsDailyBudget: 1000,
  oauthLive: false, vkClientId: 'dev-vk',
  yandexClientId: 'dev-yandex',
  oauthBaseUrl: 'http://127.0.0.1:0/api/v1',
  webUrl: 'http://localhost:3110',
  phoneLogin: true,
  adminPhone: '+79990000001',
  totpSecretKey: 'a'.repeat(64),
  playLimits: { startsPerHourPerIp: 1_000_000, answersPerMinutePerSession: 1_000_000 },
  mediaDir: os.tmpdir(),
  exportsDir: path.join(os.tmpdir(), 'blokum-test-exports'),
  mediaBaseUrl: 'http://127.0.0.1:0/api/v1/media',
};

export const okProbes: HealthProbes = {
  database: () => Promise.resolve(true),
  redis: () => Promise.resolve(true),
  diskUsedPct: () => Promise.resolve(42),
};

export interface TestDb {
  db: Db;
  url: string;
  drop(): Promise<void>;
}

/** Creates an isolated migrated database for tests. */
export async function createTestDb(): Promise<TestDb> {
  const name = `blokum_t_${createId(12)}`;
  const admin = new pg.Client({ connectionString: TEST_BASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  const url = new URL(TEST_BASE_URL);
  url.pathname = `/${name}`;
  const handle = createDb(url.toString(), { max: 4, applicationName: 'blokum-test' });
  await runMigrations(handle.db);
  return {
    db: handle.db,
    url: url.toString(),
    async drop() {
      await handle.close();
      const c = new pg.Client({ connectionString: TEST_BASE_URL });
      await c.connect();
      try {
        // An autovacuum worker of PostgreSQL runs as the superuser: FORCE may not stop it ("permission denied to terminate process").
        // It finishes in a moment, so the drop is tried again a few times; any other error is thrown at once.
        for (let attempt = 0; ; attempt++) {
          try {
            await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
            break;
          } catch (e) {
            if (attempt >= 20 || !/permission denied to terminate process/.test((e as Error).message)) throw e;
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      } finally {
        await c.end();
      }
    },
  };
}

export interface TestApp {
  app: INestApplication;
  http(): Server;
  logs: Array<Record<string, unknown>>;
  alerts: Alert[];
}

/** No-op queue: prevents real BullMQ/Redis connections in tests that don't test media. */
const noopMediaQueue: IMediaQueue = { add: () => Promise.resolve() };

export async function startTestApp(overrides: Partial<AppDeps> = {}, configOverrides: Partial<typeof testConfig> = {}): Promise<TestApp> {
  const logs: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk: Buffer, _e, cb) {
      for (const l of chunk.toString().split('\n').filter(Boolean)) logs.push(JSON.parse(l) as Record<string, unknown>);
      cb();
    },
  });
  const sent: Alert[] = [];
  const logger = createLogger({ service: 'blokum-api', version: 'test-1', level: 'debug' }, stream);
  const alerts = new Alerts({ channels: [{ name: 'test', send: (a) => (sent.push(a), Promise.resolve()) }] });
  const stubDb = {} as Db;
  const stubOtpSender: OtpSender = { sendCode: () => Promise.resolve() };
  const stubCaptcha: CaptchaVerifier = { verify: () => Promise.resolve(true) };
  // Use a mutable config copy so we can patch oauthBaseUrl after the server binds to a port.
  const dynamicConfig = { ...testConfig, ...configOverrides };
  const app = await createApp(dynamicConfig, { logger, alerts, probes: okProbes, db: stubDb, otpSender: stubOtpSender, captchaVerifier: stubCaptcha, mediaQueue: noopMediaQueue, roomSchedule: () => Promise.resolve(), ...overrides });
  await app.init();
  // Bind to an OS-assigned port so that OAuthService can call back to the dev emulator via HTTP.
  await app.listen(0);
  const addr = (app.getHttpServer() as Server).address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
  dynamicConfig.oauthBaseUrl = `http://127.0.0.1:${port}/${API_PREFIX}`;
  return { app, http: () => app.getHttpServer() as Server, logs, alerts: sent };
}

/**
 * Every user of the database who has no active subscription gets `planCode` (P7.1): tests of what the paid plans open (several access
 * points, a styled QR, XLSX, own fonts, the wheel…) say so in one line; without it a user is on «Старт», as in life.
 */
export async function grantPlan(db: Db, planCode: 'AUTHOR' | 'PLUS' | 'PRO' = 'PRO'): Promise<void> {
  const have = new Set((await db.select({ id: schema.subscriptions.userId }).from(schema.subscriptions)).map((r) => r.id));
  for (const u of await db.select({ id: schema.users.id }).from(schema.users)) {
    if (have.has(u.id)) continue;
    await db.insert(schema.subscriptions).values({ userId: u.id, planCode, period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
  }
}

/**
 * К-1 · the cookie of the OAuth state that `init` / `link` gave the browser (`bk_oauth=…`): a browser sends it back with the callback,
 * and the callback is refused without it. Tests that play the browser pass it the same way.
 */
export function oauthStateCookie(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const found = list.find((c) => c.startsWith('bk_oauth='));
  if (!found) throw new Error('нет cookie состояния OAuth');
  return found.split(';')[0]!;
}

/** Whether an answer set a session cookie (a cleared cookie of the OAuth state does not count). */
export function setsSession(res: { headers: Record<string, unknown> }): boolean {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.some((c) => /^(__Host-)?session=[^;]/.test(c));
}
