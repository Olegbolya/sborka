import { accountExportStartup, type AccountExportStartup } from './auth/account-export-config.js';

export interface ApiConfig {
  port: number;
  host: string;
  version: string;
  databaseUrl: string;
  redisUrl: string;
  dataRoot: string;
  /** A-04: origins allowed to make mutating requests (CSRF check). */
  allowedOrigins: string[];
  /** TS-30: daily OTP SMS budget for the service; when reached, only OAuth login is available. */
  smsDailyBudget: number;
  /** A-01: VK ID OAuth client id (default for dev emulator). */
  vkClientId: string;
  /** A-01: Яндекс ID OAuth client id (default for dev emulator). */
  yandexClientId: string;
  /** Base URL for OAuth provider endpoints; defaults to self for dev emulator. */
  /** true in production: real VK ID / Yandex ID instead of the development emulator. */
  oauthLive: boolean;
  /** Release gate: reject account merges while prefix-aware workers roll out. */
  accountMergePaused?: boolean;
  accountExport?: AccountExportStartup;
  oauthBaseUrl: string;
  /** Frontend URL for post-login redirect. */
  webUrl: string;
  /**
   * D-07 · the VK community of the owner that writes to creators (ADR-110); absent — off. `token` is the community key with
   * access to messages; `screenName` makes the link `vk.me/<screenName>`; `secret` and `confirmation` are from «Callback API».
   */
  vk?: { token: string; groupId: number; screenName: string; secret: string; confirmation: string };
  /**
   * A-01: login by phone code. Off unless PHONE_LOGIN=1 — the owner declined SMS for cost (ADR-033); the code is
   * kept for a cheaper provider later. In production it also needs a real `OtpSender`, which is not connected.
   */
  phoneLogin: boolean;
  /** AD-01: phone that is automatically promoted to ADMIN role on first login. */
  adminPhone: string;
  /** AD-01 · accounts promoted to ADMIN at sign-in through a provider: `vk:<id>`, `yandex:<id>` (ADR-033). */
  adminAccounts?: string[];
  /** AD-01 · login and password of the first administrator from the server environment: the account is made once at start-up (the password is then changed in the admin and this value is ignored). */
  adminBootstrap?: { login: string; password: string };
  /** AD-01: AES-256-GCM key (64 hex chars = 32 bytes) for encrypting TOTP secrets. */
  totpSecretKey: string;
  /** TS-13 · limits of frequency on the public side, by the hash of the address. */
  playLimits?: { startsPerHourPerIp: number; answersPerMinutePerSession: number; reportsPerHourPerIp?: number; roomJoinsPerHourPerIp?: number };
  /** P4.3: directory where uploaded media files are stored (under DATA_ROOT). */
  /** AD-09: where the backups are put (P9.5); the admin shows the newest one. */
  backupDir?: string;
  /** P7.3 · ЮKassa: ShopID и секретный ключ (ключ приходит только из окружения сервера, в репозитории его нет). `undefined` — оплата не подключена. */
  yookassa?: { shopId: string; secretKey: string };
  /** P7.3 · Robokassa — второй провайдер того же интерфейса. Пароли приходят из окружения сервера. */
  robokassa?: { login: string; password1: string; password2: string; password3: string; hash: 'md5' | 'sha256' | 'sha384' | 'sha512'; test: boolean };
  /**
   * ADR-113 · через кого идут новые оплаты (`PAYMENT_PROVIDER`). Возвраты и уведомления по уже созданным заказам идут через
   * того провайдера, который принял оплату, поэтому ключи прежнего провайдера после переключения остаются на сервере.
   * Без значения: ЮKassa, если есть её ключи, иначе Robokassa.
   */
  paymentProvider?: 'yookassa' | 'robokassa';
  /** TS-05 · key of Yandex Safe Browsing; without it links are checked only against the own rules and the stop-list of domains. */
  safeBrowsingKey?: string;
  /** TS-13 · Yandex SmartCaptcha before a start over the hourly limit of an address; without both keys a start over it is refused. */
  smartCaptcha?: { clientKey: string; serverKey: string };
  /** D-07 · ADR-129 · the webhook may go to http:// and local addresses: only off production (the developer's machine, tests). */
  webhookAllowPrivate?: boolean;
  /** P8.7: a project is not published without an age category. On in production; the test runs publish hundreds of projects and leave it off. */
  requireAgeRating?: boolean;
  /** A-02 · review P11.7-1, В-2: the API is closed to a person who has not accepted the required documents. On in production; the test runs make thousands of accounts directly and leave it off. */
  requireConsents?: boolean;
  /** TS-06: how long an account counts as new; 24 by default. 0 turns the whole TS-06 check off; only the e2e run sets it (one phone-less test account publishes many projects with links). */
  newAccountHours?: number;
  mediaDir: string;
  /** D-06: export files of answers, kept a day; not served by nginx. */
  exportsDir: string;
  /** P4.3: base URL for serving media files (media.blokker.ru in production, /api/v1/media in dev). */
  mediaBaseUrl: string;
}

const DEV_DATABASE_URL = 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_dev';
const DEV_REDIS_URL = 'redis://127.0.0.1:6379/3';

/** Reads API settings from the environment; fails fast on invalid values. Production requires explicit URLs. */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const port = env.API_PORT ?? env.PORT ?? '3100';
  const parsed = Number(port);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Неверный порт API: «${port}»`);
  }
  const production = env.NODE_ENV === 'production';
  const mergePause = env.ACCOUNT_MERGE_PAUSED;
  if (mergePause !== undefined && mergePause !== '0' && mergePause !== '1') {
    throw new Error('ACCOUNT_MERGE_PAUSED — 0 или 1');
  }
  const databaseUrl = env.DATABASE_URL ?? (production ? undefined : DEV_DATABASE_URL);
  const redisUrl = env.REDIS_URL ?? (production ? undefined : DEV_REDIS_URL);
  if (!databaseUrl) throw new Error('Не задан DATABASE_URL (в рабочей среде он обязателен)');
  if (!redisUrl) throw new Error('Не задан REDIS_URL (в рабочей среде он обязателен)');
  // In production the public address (PUBLIC_URL) is the single source: origins, login redirect and site address follow it.
  const publicUrl = (env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  const rawOrigins = env.ALLOWED_ORIGINS ?? (publicUrl ? `${publicUrl},${publicUrl.replace('://', '://www.')}` : `http://localhost:3110`);
  const smsDailyBudget = env.SMS_DAILY_BUDGET ? Number(env.SMS_DAILY_BUDGET) : 1000;
  if (!Number.isInteger(smsDailyBudget) || smsDailyBudget < 0) {
    throw new Error(`Неверный суточный бюджет СМС: «${env.SMS_DAILY_BUDGET}»`);
  }
  if (production && !env.TOTP_SECRET_KEY) throw new Error('Не задан TOTP_SECRET_KEY (в рабочей среде он обязателен)');
  if (env.TOTP_SECRET_KEY && !/^[0-9a-f]{64}$/i.test(env.TOTP_SECRET_KEY)) throw new Error('TOTP_SECRET_KEY — 64 шестнадцатеричных символа');
  const apiPort = env.API_PORT ?? env.PORT ?? '3100';
  const accountExport = accountExportStartup(env);
  const selfBaseUrl = `http://${env.API_HOST ?? '127.0.0.1'}:${apiPort}`;
  return {
    port: parsed,
    host: env.API_HOST ?? '127.0.0.1',
    version: env.APP_VERSION ?? 'dev',
    databaseUrl,
    redisUrl,
    dataRoot: env.DATA_ROOT ?? '/',
    allowedOrigins: rawOrigins.split(',').map((s) => s.trim()).filter(Boolean),
    smsDailyBudget,
    // Production talks to the real VK ID / Yandex ID, and a service without the owner's keys is simply not offered.
    oauthLive: production,
    vkClientId: env.VK_CLIENT_ID ?? (production ? '' : 'dev-vk'),
    yandexClientId: env.YANDEX_CLIENT_ID ?? (production ? '' : 'dev-yandex'),
    oauthBaseUrl: env.OAUTH_BASE_URL ?? (publicUrl ? `${publicUrl}/api/v1` : `${selfBaseUrl}/api/v1`),
    webUrl: env.WEB_URL ?? (publicUrl || 'http://localhost:3110'),
    // D-07: the community of the owner in VK. Without all five values it is simply off: the settings say so, nothing is sent.
    ...vkConfig(env),
    phoneLogin: env.PHONE_LOGIN === '1',
    accountMergePaused: mergePause === '1',
    ...(accountExport ? { accountExport } : {}),
    adminPhone: env.ADMIN_PHONE ?? '',
    adminAccounts: (env.ADMIN_ACCOUNTS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    ...(env.ADMIN_LOGIN?.trim() && env.ADMIN_PASSWORD ? { adminBootstrap: { login: env.ADMIN_LOGIN.trim().toLowerCase(), password: env.ADMIN_PASSWORD } } : {}),
    totpSecretKey: env.TOTP_SECRET_KEY ?? 'a'.repeat(64),
    playLimits: { startsPerHourPerIp: Number(env.PLAY_STARTS_PER_HOUR_PER_IP ?? 120), answersPerMinutePerSession: Number(env.PLAY_ANSWERS_PER_MINUTE ?? 240), reportsPerHourPerIp: Number(env.REPORTS_PER_HOUR_PER_IP ?? 5), roomJoinsPerHourPerIp: Number(env.ROOM_JOINS_PER_HOUR_PER_IP ?? 60) },
    ...(env.BACKUP_DIR ? { backupDir: env.BACKUP_DIR } : {}),
    ...(env.YOOKASSA_SHOP_ID?.trim() && env.YOOKASSA_SECRET_KEY?.trim() ? { yookassa: { shopId: env.YOOKASSA_SHOP_ID.trim(), secretKey: env.YOOKASSA_SECRET_KEY.trim() } } : {}),
    ...(env.ROBOKASSA_LOGIN?.trim() && env.ROBOKASSA_PASSWORD1 && env.ROBOKASSA_PASSWORD2 && env.ROBOKASSA_PASSWORD3
      ? {
          robokassa: {
            login: env.ROBOKASSA_LOGIN.trim(),
            password1: env.ROBOKASSA_PASSWORD1,
            password2: env.ROBOKASSA_PASSWORD2,
            password3: env.ROBOKASSA_PASSWORD3,
            hash: (['md5', 'sha256', 'sha384', 'sha512'] as const).find((h) => h === env.ROBOKASSA_HASH?.trim().toLowerCase()) ?? 'md5',
            test: env.ROBOKASSA_TEST === '1',
          },
        }
      : {}),
    ...paymentProviderChoice(env),
    ...(env.NEW_ACCOUNT_HOURS !== undefined && Number.isFinite(Number(env.NEW_ACCOUNT_HOURS)) && Number(env.NEW_ACCOUNT_HOURS) >= 0 ? { newAccountHours: Number(env.NEW_ACCOUNT_HOURS) } : {}),
    requireAgeRating: env.REQUIRE_AGE_RATING !== undefined ? env.REQUIRE_AGE_RATING !== '0' : production,
    requireConsents: env.REQUIRE_CONSENTS !== undefined ? env.REQUIRE_CONSENTS !== '0' : production,
    ...(env.SMARTCAPTCHA_CLIENT_KEY?.trim() && env.SMARTCAPTCHA_SERVER_KEY?.trim() ? { smartCaptcha: { clientKey: env.SMARTCAPTCHA_CLIENT_KEY.trim(), serverKey: env.SMARTCAPTCHA_SERVER_KEY.trim() } } : {}),
    ...(env.YANDEX_SAFEBROWSING_KEY?.trim() ? { safeBrowsingKey: env.YANDEX_SAFEBROWSING_KEY.trim() } : {}),
    webhookAllowPrivate: !production,
    mediaDir: env.MEDIA_DIR ?? (production ? '/srv/blokum/media' : `${env.DATA_ROOT ?? '/tmp'}/blokum-media`),
    exportsDir: env.EXPORTS_DIR ?? (production ? `${env.DATA_ROOT ?? '/srv/blokum'}/exports` : `${env.DATA_ROOT ?? '/tmp'}/blokum-exports`),
    mediaBaseUrl: env.MEDIA_BASE_URL ?? `http://${env.API_HOST ?? '127.0.0.1'}:${parsed}/api/v1/media`,
  };
}

/**
 * ADR-113 · `PAYMENT_PROVIDER=yookassa|robokassa`. An unknown name or a provider whose keys are absent stops the start: a typo on
 * the server must not quietly send the payments to the other provider (the deploy then rolls back to the running version).
 */
export function paymentProviderChoice(env: NodeJS.ProcessEnv): { paymentProvider?: 'yookassa' | 'robokassa' } {
  const raw = env.PAYMENT_PROVIDER?.trim().toLowerCase();
  if (!raw) return {};
  if (raw !== 'yookassa' && raw !== 'robokassa') throw new Error(`Неизвестный платёжный провайдер в PAYMENT_PROVIDER: «${raw}». Допустимо: yookassa или robokassa`);
  const keys = raw === 'yookassa' ? Boolean(env.YOOKASSA_SHOP_ID?.trim() && env.YOOKASSA_SECRET_KEY?.trim()) : Boolean(env.ROBOKASSA_LOGIN?.trim() && env.ROBOKASSA_PASSWORD1 && env.ROBOKASSA_PASSWORD2 && env.ROBOKASSA_PASSWORD3);
  if (!keys) throw new Error(`PAYMENT_PROVIDER=${raw}, но ключи этого провайдера не заданы`);
  return { paymentProvider: raw };
}

/** D-07 · the five values of the VK community (ADR-110); any one missing or the id not a number — off. */
function vkConfig(env: NodeJS.ProcessEnv): { vk?: NonNullable<ApiConfig['vk']> } {
  const token = env.VK_GROUP_TOKEN?.trim();
  // «230000001», «club230000001», «public230000001», «-230000001» — as VK shows the id in different places.
  const groupId = Number(env.VK_GROUP_ID?.trim().replace(/^(club|public|-)/i, ''));
  const screenName = vkScreenName(env.VK_GROUP_SCREEN_NAME);
  const secret = env.VK_CALLBACK_SECRET?.trim();
  const confirmation = env.VK_CALLBACK_CONFIRMATION?.trim();
  if (!token || !Number.isInteger(groupId) || groupId <= 0 || !screenName || !secret || !confirmation) return {};
  return { vk: { token, groupId, screenName, secret, confirmation } };
}

/**
 * The short address of the community however it was copied: «blokker_ru», «@blokker_ru», «vk.com/blokker_ru»,
 * «https://vk.ru/blokker_ru/», «https://m.vk.com/blokker_ru?from=…». Anything that is not an address — empty (off).
 */
export function vkScreenName(raw: string | undefined): string {
  const name = (raw ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.|m\.)/i, '')
    .replace(/^(vk\.com|vk\.ru|vk\.me|vkontakte\.ru)\//i, '')
    .replace(/^@/, '')
    .split(/[/?#]/)[0]!
    .trim();
  return /^[A-Za-z0-9_.]+$/.test(name) ? name : '';
}
