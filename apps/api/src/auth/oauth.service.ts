import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { BlockedIdentitiesService } from '../admin/blocked-identities.service.js';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { and, eq, isNull } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import type { ApiConfig } from '../config.js';
import { API_CONFIG, DB, OAUTH_STATE_STORE } from '../tokens.js';
import type { OAuthStateData, OAuthStateStore } from './oauth-state.js';
import type { RequestUser } from './session.service.js';
import { SessionService } from './session.service.js';
import { AdminMfaService } from './admin-mfa.service.js';
import { AuditLogService } from './audit-log.service.js';

/** A-01: supported OAuth providers. */
export type OAuthProvider = 'vk' | 'yandex';

interface ProviderConfig {
  clientId: string;
  authorizationUrl: string;
  tokenUrl: string;
  profileUrl: string;
  scope: string;
  /** What the provider's API expects before the token: Yandex ID wants «OAuth», the dev emulator «Bearer». */
  authScheme: 'OAuth' | 'Bearer';
}

interface VkProfile {
  response: Array<{ id: number; first_name: string; last_name: string }>;
}

interface VkIdProfile {
  user?: { user_id: string | number; first_name?: string; last_name?: string };
}

interface YandexProfile {
  id: string;
  display_name: string;
  login: string;
}

function generateCodeVerifier(): string {
  return randomBytes(32).toString('base64url');
}

function computeCodeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function generateState(): string {
  return randomBytes(24).toString('hex');
}

/** A-06 · what binding one more way in ended with; the cabinet shows it on the account page. */
export type LinkOutcome = { linked: OAuthProvider } | { merge: string } | { error: 'taken' | 'blocked' | 'oauth' };

const PROVIDER_ENUM: Record<OAuthProvider, 'VK' | 'YANDEX'> = { vk: 'VK', yandex: 'YANDEX' };
const MERGE_KEY = (token: string): string => `merge:${token}`;

@Injectable()
export class OAuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(OAUTH_STATE_STORE) private readonly stateStore: OAuthStateStore,
    private readonly sessions: SessionService,
    private readonly mfa: AdminMfaService,
    private readonly audit: AuditLogService,
    @Optional() private readonly flags?: FeatureFlagsService,
    @Optional() private readonly blocked?: BlockedIdentitiesService,
  ) {}

  /** A-01: builds the authorization URL and stores state+PKCE for the callback. With `linkUserId` (A-06) the flow binds, not signs in. */
  async initFlow(provider: OAuthProvider, linkUserId?: string): Promise<string> {
    const cfg = this.providerConfig(provider);
    const state = generateState();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = computeCodeChallenge(codeVerifier);
    const redirectUri = this.callbackUri(provider);

    await this.stateStore.save(state, { provider, codeVerifier, redirectUri, ...(linkUserId ? { linkUserId } : {}) });

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: cfg.scope,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${cfg.authorizationUrl}?${params.toString()}`;
  }

  /** A-01: exchanges code for token, fetches profile, finds or creates user, returns session token. */
  async processCallback(provider: OAuthProvider, code: string, state: string, ip: string, ua: string, deviceId?: string, sessionUserId?: string | null): Promise<{ token: string; user: RequestUser } | { mfa: string; user: RequestUser } | { link: LinkOutcome }> {
    const stateData = await this.stateStore.get(state);
    if (!stateData || stateData.provider !== provider || stateData.mergeFromUserId) {
      throw new BadRequestException({ error: { code: 'INVALID_OAUTH_STATE', message: 'Неверный или устаревший ответ сервиса входа. Попробуйте войти ещё раз' } });
    }
    await this.stateStore.delete(state);
    if (stateData.linkUserId) {
      // A-06: binding goes back to the account page with a result, never to the login page and never with a new session.
      // К-1: and only in the session of the account that asked for it — a binding address opened by somebody else binds nothing.
      if (sessionUserId !== stateData.linkUserId) return { link: { error: 'oauth' } };
      try {
        const id = await this.fetchIdentity(provider, code, state, stateData, deviceId);
        return { link: await this.bind(stateData.linkUserId, provider, id.providerUserId, ip) };
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 403) return { link: { error: 'blocked' } };
        if (e instanceof BadRequestException) return { link: { error: 'oauth' } };
        throw e;
      }
    }
    const { providerUserId, displayName } = await this.fetchIdentity(provider, code, state, stateData, deviceId);

    // TS-31, TS-32: a VK / Яндекс account of a blocked person neither logs in nor registers a new account.
    await this.blocked?.assertFree(provider === 'vk' ? 'VK' : 'YANDEX', providerUserId, 'LOGIN', ip);
    const user = await this.findOrCreateUser(provider, providerUserId, displayName);
    // AD-01: an administrator or a moderator needs the second factor; no session before it.
    if (user.status === 'ACTIVE' && this.mfa.required(user)) return { mfa: await this.mfa.begin(user.id), user };
    const token = await this.sessions.create(user.id, { ip, ua });
    return { token, user };
  }

  /** The code is exchanged for a token and the profile is read: who this person is at the provider. */
  private async fetchIdentity(provider: OAuthProvider, code: string, state: string, stateData: OAuthStateData, deviceId?: string): Promise<{ providerUserId: string; displayName: string }> {
    const cfg = this.providerConfig(provider);
    const live = this.config.oauthLive;

    // The provider's answer is read defensively: a network error or a slow provider is «the login failed», never a 500.
    const call = async (url: string, init: RequestInit): Promise<Response> => {
      try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
      } catch {
        throw new BadRequestException({ error: { code: 'OAUTH_TOKEN_FAILED', message: 'Провайдер не ответил' } });
      }
    };
    const form = (values: Record<string, string>): string => new URLSearchParams(values).toString();

    const tokenParams: Record<string, string> = {
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      code,
      redirect_uri: stateData.redirectUri,
      code_verifier: stateData.codeVerifier,
    };
    // VK ID wants the device and the state back; Yandex ID needs neither (PKCE replaces the secret key).
    if (live && provider === 'vk') {
      if (!deviceId) throw new BadRequestException({ error: { code: 'OAUTH_TOKEN_FAILED', message: 'VK ID не вернул идентификатор устройства' } });
      tokenParams.device_id = deviceId;
      tokenParams.state = state;
    }
    const tokenRes = await call(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(live ? {} : { 'X-Blokum-CSRF': '1' }) },
      body: form(tokenParams),
    });
    if (!tokenRes.ok) {
      throw new BadRequestException({ error: { code: 'OAUTH_TOKEN_FAILED', message: 'Не удалось получить токен от провайдера' } });
    }
    const tokenBody = await tokenRes.json() as { access_token?: string };
    const accessToken = tokenBody.access_token;
    if (!accessToken) {
      throw new BadRequestException({ error: { code: 'OAUTH_TOKEN_FAILED', message: 'Сервис входа не вернул ключ доступа' } });
    }

    const profileRes = live && provider === 'vk'
      ? await call(cfg.profileUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: cfg.clientId, access_token: accessToken }) })
      : await call(cfg.profileUrl, { headers: { Authorization: `${cfg.authScheme} ${accessToken}` } });
    if (!profileRes.ok) {
      throw new BadRequestException({ error: { code: 'OAUTH_PROFILE_FAILED', message: 'Не удалось получить профиль пользователя' } });
    }
    const profileBody = await profileRes.json();
    const { providerUserId, displayName } = this.extractProfile(provider, profileBody);
    if (!providerUserId) {
      throw new BadRequestException({ error: { code: 'OAUTH_PROFILE_FAILED', message: 'Провайдер не вернул идентификатор пользователя' } });
    }
    return { providerUserId, displayName };
  }

  /**
   * A-06 · binds a VK / Яндекс account to the signed-in one. Free — it is added; already here — nothing to do; another account of this
   * provider is already bound — «taken» (unbind it first); it signs in to another account of the site — an offer to join that account.
   */
  private async bind(userId: string, provider: OAuthProvider, providerUserId: string, ip: string): Promise<LinkOutcome> {
    // TS-32: binding the identifier of a blocked account to another account is the same return, by a side door.
    await this.blocked?.assertFree(PROVIDER_ENUM[provider], providerUserId, 'LINK', ip);
    const [owner] = await this.db
      .select({ userId: schema.authIdentities.userId })
      .from(schema.authIdentities)
      .where(and(eq(schema.authIdentities.provider, PROVIDER_ENUM[provider]), eq(schema.authIdentities.providerUserId, providerUserId)));
    if (owner?.userId === userId) return { linked: provider };
    if (owner) {
      const token = randomBytes(24).toString('hex');
      await this.stateStore.save(MERGE_KEY(token), { provider, codeVerifier: '', redirectUri: '', linkUserId: userId, mergeFromUserId: owner.userId });
      return { merge: token };
    }
    const [same] = await this.db
      .select({ id: schema.authIdentities.id })
      .from(schema.authIdentities)
      .where(and(eq(schema.authIdentities.userId, userId), eq(schema.authIdentities.provider, PROVIDER_ENUM[provider])));
    if (same) return { error: 'taken' };
    await this.db.insert(schema.authIdentities).values({ id: createId(24), userId, provider: PROVIDER_ENUM[provider], providerUserId });
    await this.audit.log({ actorId: userId, action: 'IDENTITY_LINKED', targetType: 'user', targetId: userId, meta: { provider } });
    return { linked: provider };
  }

  /** A-06 · the offer made by `bind`: whose account joins this one. `null` — no such offer for this person (or it is older than 10 minutes). */
  async mergeOffer(token: string, userId: string): Promise<{ fromUserId: string; provider: OAuthProvider } | null> {
    if (!/^[0-9a-f]{48}$/.test(token)) return null;
    const data = await this.stateStore.get(MERGE_KEY(token));
    if (!data?.mergeFromUserId || data.linkUserId !== userId) return null;
    return { fromUserId: data.mergeFromUserId, provider: data.provider as OAuthProvider };
  }

  /** A-06 · an offer is used once. */
  async dropMergeOffer(token: string): Promise<void> {
    await this.stateStore.delete(MERGE_KEY(token));
  }

  /** A-06 · the ways in of this account, oldest first. */
  async identities(userId: string): Promise<Array<{ provider: 'vk' | 'yandex' | 'phone'; createdAt: Date }>> {
    const rows = await this.db
      .select({ provider: schema.authIdentities.provider, createdAt: schema.authIdentities.createdAt })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, userId))
      .orderBy(schema.authIdentities.createdAt);
    return rows.map((r) => ({ provider: r.provider.toLowerCase() as 'vk' | 'yandex' | 'phone', createdAt: r.createdAt }));
  }

  /** A-06: unlinks a provider identity; requires at least one other identity to remain. */
  async unlinkIdentity(userId: string, provider: OAuthProvider): Promise<void> {
    const all = await this.db.select().from(schema.authIdentities).where(eq(schema.authIdentities.userId, userId));
    if (!all.some((i) => i.provider === PROVIDER_ENUM[provider])) {
      throw new BadRequestException({ error: { code: 'NOT_LINKED', message: 'Этот способ входа не привязан' } });
    }
    if (all.length <= 1) {
      throw new BadRequestException({ error: { code: 'CANNOT_UNLINK_LAST_IDENTITY', message: 'Нельзя отвязать последний способ входа' } });
    }
    await this.db
      .delete(schema.authIdentities)
      .where(and(eq(schema.authIdentities.userId, userId), eq(schema.authIdentities.provider, PROVIDER_ENUM[provider])));
    await this.audit.log({ actorId: userId, action: 'IDENTITY_UNLINKED', targetType: 'user', targetId: userId, meta: { provider } });
  }

  private callbackUri(provider: OAuthProvider): string {
    return `${this.config.oauthBaseUrl}/auth/oauth/${provider}/callback`;
  }

  /** Whether the login through this provider can be offered: in production only with the owner's keys. */
  isEnabled(provider: OAuthProvider): boolean {
    if (!this.config.oauthLive) return true;
    return (provider === 'vk' ? this.config.vkClientId : this.config.yandexClientId) !== '';
  }

  private providerConfig(provider: OAuthProvider): ProviderConfig {
    if (!this.isEnabled(provider)) {
      throw new BadRequestException({ error: { code: 'OAUTH_PROVIDER_DISABLED', message: 'Вход через этот сервис пока не подключён' } });
    }
    if (this.config.oauthLive) {
      // Real services (the addresses are from the providers' own documentation).
      if (provider === 'vk') {
        return {
          clientId: this.config.vkClientId,
          authorizationUrl: 'https://id.vk.ru/authorize',
          tokenUrl: 'https://id.vk.ru/oauth2/auth',
          profileUrl: 'https://id.vk.ru/oauth2/user_info',
          scope: 'vkid.personal_info',
          authScheme: 'Bearer',
        };
      }
      return {
        clientId: this.config.yandexClientId,
        authorizationUrl: 'https://oauth.yandex.ru/authorize',
        tokenUrl: 'https://oauth.yandex.ru/token',
        profileUrl: 'https://login.yandex.ru/info?format=json',
        scope: 'login:info',
        authScheme: 'OAuth',
      };
    }
    const base = this.config.oauthBaseUrl;
    if (provider === 'vk') {
      return {
        clientId: this.config.vkClientId,
        authorizationUrl: `${base}/dev/oauth/vk/authorize`,
        tokenUrl: `${base}/dev/oauth/vk/token`,
        profileUrl: `${base}/dev/oauth/vk/me`,
        scope: 'email',
        authScheme: 'Bearer',
      };
    }
    return {
      clientId: this.config.yandexClientId,
      authorizationUrl: `${base}/dev/oauth/yandex/authorize`,
      tokenUrl: `${base}/dev/oauth/yandex/token`,
      profileUrl: `${base}/dev/oauth/yandex/me`,
      scope: 'login:email login:info',
      authScheme: 'Bearer',
    };
  }

  private extractProfile(provider: OAuthProvider, body: unknown): { providerUserId: string; displayName: string } {
    if (provider === 'vk') {
      // The emulator answers `{ response: [..] }`, VK ID itself `{ user: { user_id, first_name, last_name } }`.
      const real = (body as VkIdProfile).user;
      const item = real ?? (body as VkProfile).response?.[0];
      const id = real ? real.user_id : (item as { id?: number } | undefined)?.id;
      const name = `${item?.first_name ?? ''} ${item?.last_name ?? ''}`.trim();
      return { providerUserId: id === undefined || id === null ? '' : String(id), displayName: name || 'Пользователь' };
    }
    const p = body as YandexProfile;
    return { providerUserId: p.id ? String(p.id) : '', displayName: p.display_name ?? p.login ?? 'Пользователь' };
  }

  private async findOrCreateUser(provider: OAuthProvider, providerUserId: string, displayName: string): Promise<RequestUser> {
    const providerEnum = provider.toUpperCase() as 'VK' | 'YANDEX';
    const existing = await this.db
      .select({ users: schema.users })
      .from(schema.authIdentities)
      .innerJoin(schema.users, eq(schema.authIdentities.userId, schema.users.id))
      .where(and(eq(schema.authIdentities.providerUserId, providerUserId), eq(schema.authIdentities.provider, providerEnum)))
      .limit(1);

    // AD-01: the first administrator is named by the account at the provider (ADMIN_ACCOUNTS), not by the person.
    const listed = (this.config.adminAccounts ?? []).includes(`${provider}:${providerUserId}`.toLowerCase());

    if (existing[0]) {
      const u = existing[0].users;
      if (listed && u.role === 'USER') {
        await this.db.update(schema.users).set({ role: 'ADMIN' }).where(eq(schema.users.id, u.id));
        // Review P11.7-1, В-7: sessions opened before the promotion would become administrator sessions without the second step.
        await this.db.update(schema.sessions).set({ revokedAt: new Date() }).where(and(eq(schema.sessions.userId, u.id), isNull(schema.sessions.revokedAt)));
        await this.audit.log({ actorId: u.id, action: 'ROLE_ADMIN_BY_ACCOUNT', targetType: 'user', targetId: u.id });
        return { id: u.id, role: 'ADMIN', status: u.status, displayName: u.displayName, phoneE164: u.phoneE164 };
      }
      return { id: u.id, role: u.role, status: u.status, displayName: u.displayName, phoneE164: u.phoneE164 };
    }

    // AD-07: the first administrators (ADMIN_ACCOUNTS) can always get in; for others the door is shut while registration is off.
    if (!listed) await this.flags?.require('REGISTRATION_ENABLED', 'Регистрация новых пользователей временно закрыта. Попробуйте позже.');
    const id = createId(24);
    const role = listed ? 'ADMIN' : 'USER';
    const linked = await this.db.transaction(async (tx) => {
      await tx.insert(schema.users).values({ id, displayName, role, status: 'ACTIVE' });
      const [created] = await tx.insert(schema.authIdentities)
        .values({ id: createId(24), userId: id, provider: providerEnum, providerUserId })
        .onConflictDoNothing({ target: [schema.authIdentities.provider, schema.authIdentities.providerUserId] })
        .returning({ id: schema.authIdentities.id });
      if (created) return true;
      await tx.delete(schema.users).where(eq(schema.users.id, id));
      return false;
    });
    if (!linked) return this.findOrCreateUser(provider, providerUserId, displayName);
    if (listed) await this.audit.log({ actorId: id, action: 'ROLE_ADMIN_BY_ACCOUNT', targetType: 'user', targetId: id });
    return { id, role, status: 'ACTIVE', displayName, phoneE164: null };
  }
}
