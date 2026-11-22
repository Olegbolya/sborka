import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiConfig } from '../config.js';
import { API_CONFIG } from '../tokens.js';
import { Public } from './decorators.js';
import { type OAuthProvider, OAuthService } from './oauth.service.js';
import { SessionService, parseSessionCookie, sessionCookieHeader } from './session.service.js';
import { OAUTH_STATE_COOKIE, oauthStateCookie, stateBelongsToBrowser, stateOfAuthUrl } from './oauth-state.js';
import { AdminMfaService, MFA_COOKIE } from './admin-mfa.service.js';
import { clientIp } from '../client-ip.js';

const cookieOf = (req: Request, name: string): string | undefined => req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1];
const mfaCookie = (value: string, secure: boolean, maxAgeSec = 600): string => `${MFA_COOKIE}=${value}; Path=/api/v1/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
const clientOf = (req: Request): { ip: string; ua: string } => ({ ip: clientIp(req), ua: req.headers['user-agent'] ?? '' });

@Public()
@Controller('auth/oauth')
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly mfa: AdminMfaService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly sessions: SessionService,
  ) {}

  private secure(): boolean {
    return this.config.databaseUrl.includes('ssl') || process.env.NODE_ENV === 'production';
  }

  /** The login page offers only the services that are connected (in production — those with the owner's keys). */
  @Get('providers')
  providers(): { vk: boolean; yandex: boolean } {
    return { vk: this.oauth.isEnabled('vk'), yandex: this.oauth.isEnabled('yandex') };
  }

  @Get(':provider/init')
  async init(@Param('provider') provider: string, @Res() res: Response): Promise<void> {
    const p = this.assertProvider(provider);
    if (!this.oauth.isEnabled(p)) {
      res.redirect(302, `${this.config.webUrl}/login?error=provider`);
      return;
    }
    const url = await this.oauth.initFlow(p);
    // К-1: the state is bound to this browser; the callback is accepted only with this cookie.
    res.setHeader('Set-Cookie', oauthStateCookie(stateOfAuthUrl(url), this.secure()));
    res.redirect(302, url);
  }

  @Get(':provider/callback')
  async callback(
    @Param('provider') provider: string,
    @Query('code') code: string,
    @Query('state') state: string,
    @Req() req: Request,
    @Res() res: Response,
    @Query('device_id') deviceId?: string,
  ): Promise<void> {
    const p = this.assertProvider(provider);
    if (!code || !state) {
      // A refusal at the provider comes back without a code.
      res.redirect(302, `${this.config.webUrl}/login?error=oauth`);
      return;
    }
    // К-1: a callback with a state this browser did not start (an address sent by somebody else) is refused; the cookie is used once.
    const ownState = stateBelongsToBrowser(cookieOf(req, OAUTH_STATE_COOKIE), state);
    const clearState = oauthStateCookie('', this.secure());
    if (!ownState) {
      res.setHeader('Set-Cookie', clearState);
      res.redirect(302, `${this.config.webUrl}/login?error=oauth`);
      return;
    }
    const { ip, ua } = clientOf(req);
    // A-06: a binding is finished only in the session of the account that asked for it.
    const sessionToken = parseSessionCookie(req.headers.cookie);
    const sessionUserId = sessionToken ? ((await this.sessions.validate(sessionToken))?.user.id ?? null) : null;
    let result: Awaited<ReturnType<OAuthService['processCallback']>>;
    try {
      result = await this.oauth.processCallback(p, code, state, ip, ua, deviceId, sessionUserId);
    } catch (e) {
      res.setHeader('Set-Cookie', clearState);
      // The participant sees the login page with a Russian message, not a JSON error page.
      if (e instanceof BadRequestException) {
        res.redirect(302, `${this.config.webUrl}/login?error=oauth`);
        return;
      }
      // TS-31: the account (or this VK / Яндекс account) is closed.
      if (e instanceof HttpException && e.getStatus() === 403) {
        res.redirect(302, `${this.config.webUrl}/login?error=blocked`);
        return;
      }
      throw e;
    }
    if ('link' in result) {
      // A-06: binding returns to the account page; the session cookie is not touched.
      const r = result.link;
      const q = 'linked' in r ? `linked=${r.linked}` : 'merge' in r ? `merge=${r.merge}` : `link_error=${r.error}`;
      res.setHeader('Set-Cookie', clearState);
      res.redirect(302, `${this.config.webUrl}/account?${q}`);
      return;
    }
    const secure = this.secure();
    if ('mfa' in result) {
      // AD-01: no session yet — the second factor comes first.
      res.setHeader('Set-Cookie', [mfaCookie(result.mfa, secure), clearState]);
      res.redirect(302, `${this.config.webUrl}/login/2fa`);
      return;
    }
    res.setHeader('Set-Cookie', [sessionCookieHeader(result.token, secure), clearState]);
    // The onboarding page sends a user who has already accepted everything straight to the cabinet.
    res.redirect(302, `${this.config.webUrl}/onboarding`);
  }

  /** AD-01 · what the second step needs: the code, or (the first time) the secret to put into an authenticator. */
  @Post('mfa/start')
  @HttpCode(200)
  async mfaStart(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const secure = this.config.databaseUrl.includes('ssl') || process.env.NODE_ENV === 'production';
    const started = await this.mfa.start(cookieOf(req, MFA_COOKIE));
    res.setHeader('Set-Cookie', mfaCookie(started.pending, secure));
    const { pending: _pending, ...rest } = started;
    return rest;
  }

  /** AD-01 · the code is right: the session begins (and the first time the backup codes are shown once). */
  @Post('mfa/verify')
  @HttpCode(200)
  async mfaVerify(@Body() body: { code?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const secure = this.config.databaseUrl.includes('ssl') || process.env.NODE_ENV === 'production';
    const { ip, ua } = clientOf(req);
    const { token, user, backupCodes } = await this.mfa.verify(cookieOf(req, MFA_COOKIE), body?.code, ip, ua);
    res.setHeader('Set-Cookie', [sessionCookieHeader(token, secure), mfaCookie('', secure, 0)]);
    return { user: { id: user.id, role: user.role, displayName: user.displayName }, ...(backupCodes ? { backupCodes } : {}) };
  }

  private assertProvider(raw: string): OAuthProvider {
    if (raw === 'vk' || raw === 'yandex') return raw;
    throw new BadRequestException({ error: { code: 'UNKNOWN_OAUTH_PROVIDER', message: `Неизвестный провайдер: ${raw}` } });
  }
}
