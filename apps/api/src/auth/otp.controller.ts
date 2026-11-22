import { Body, Controller, HttpCode, Inject, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiConfig } from '../config.js';
import { API_CONFIG } from '../tokens.js';
import { Public } from './decorators.js';
import { OtpService } from './otp.service.js';
import { sessionCookieHeader } from './session.service.js';
import { AdminMfaService, MFA_COOKIE } from './admin-mfa.service.js';

/** AD-01, М-7 · the pending second step after the SMS code: this browser only, ten minutes, only for the second step. */
const otpMfaCookie = (value: string, secure: boolean, maxAgeSec = 600): string => `${MFA_COOKIE}=${value}; Path=/api/v1/auth/otp; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
const cookieOf = (req: Request, name: string): string | undefined => req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1];
import { clientIp } from '../client-ip.js';

class RequestCodeDto {
  phone!: string;
  captchaToken!: string;
}

class VerifyCodeDto {
  phone!: string;
  code!: string;
}

class VerifyTotpDto {
  phone!: string;
  code!: string;
}

@Public()
@Controller('auth/otp')
export class OtpController {
  constructor(
    private readonly otp: OtpService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly mfa: AdminMfaService,
  ) {}

  /** A-01, TS-30: request an OTP code for the given phone number. */
  @Post('request')
  @HttpCode(200)
  async requestCode(@Body() body: RequestCodeDto, @Req() req: Request): Promise<{ ok: true }> {
    const ip = clientIp(req) || '0.0.0.0';
    await this.otp.requestCode(body.phone, body.captchaToken ?? '', ip);
    return { ok: true };
  }

  /** A-01: verify OTP code; sets session cookie or returns requiresTotp for 2FA accounts. */
  @Post('verify')
  @HttpCode(200)
  async verifyCode(@Body() body: VerifyCodeDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ requiresTotp: true } | { user: { id: string; role: string; displayName: string } }> {
    const ip = clientIp(req) || '0.0.0.0';
    const ua = req.headers['user-agent'] ?? '';
    const result = await this.otp.verifyCode(body.phone, body.code, ip, ua);
    const secure = this.config.databaseUrl.includes('ssl') || process.env.NODE_ENV === 'production';
    if (result.requiresTotp) {
      res.setHeader('Set-Cookie', otpMfaCookie(result.pending, secure));
      return { requiresTotp: true };
    }
    res.setHeader('Set-Cookie', sessionCookieHeader(result.token, secure));
    return { user: { id: result.user.id, role: result.user.role, displayName: result.user.displayName } };
  }

  /**
   * AD-01 · second factor after the SMS code: the code of the authenticator or a backup code. М-7 of the review P11.2: it is accepted only
   * from the browser that passed the SMS step (the pending cookie) and, as after VK ID / Яндекс ID, at most five times in ten minutes.
   */
  @Post('totp-verify')
  @HttpCode(200)
  async verifyTotp(@Body() body: VerifyTotpDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ user: { id: string; role: string; displayName: string } }> {
    const pending = cookieOf(req, MFA_COOKIE);
    if (!pending) throw new UnauthorizedException({ error: { code: 'OTP_NOT_VERIFIED', message: 'Сначала выполните вход по СМС-коду' } });
    const ip = clientIp(req) || '0.0.0.0';
    const ua = req.headers['user-agent'] ?? '';
    const { token, user } = await this.mfa.verify(pending, body?.code, ip, ua);
    const secure = this.config.databaseUrl.includes('ssl') || process.env.NODE_ENV === 'production';
    res.setHeader('Set-Cookie', [sessionCookieHeader(token, secure), otpMfaCookie('', secure, 0)]);
    return { user: { id: user.id, role: user.role, displayName: user.displayName } };
  }
}
