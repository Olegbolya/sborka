import { HttpException } from '@nestjs/common';

/**
 * TS-13 · Yandex SmartCaptcha before the start of a passage (review P11.7-3, В-6). Many starts from one address are not refused
 * any more: a school Wi-Fi, a party with a QR code or the mobile internet of an operator put hundreds of people behind one address.
 * Over the hourly limit the browser of the participant asks the invisible captcha; a person passes it without noticing, a script
 * does not. The secret key never leaves the API.
 */
export const PLAY_CAPTCHA = Symbol('PLAY_CAPTCHA');

export interface PlayCaptcha {
  /** The public key the widget in the browser is drawn with. */
  readonly clientKey: string;
  verify(token: string, ip: string): Promise<boolean>;
}

const VALIDATE_URL = 'https://smartcaptcha.yandexcloud.net/validate';

export class YandexSmartCaptcha implements PlayCaptcha {
  constructor(
    readonly clientKey: string,
    private readonly serverKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /**
   * `status: ok` — a person. When the service itself does not answer (not 200, a timeout), the participant is let in, as Yandex
   * advises: a fault of the captcha must not close every project; the hourly ceiling of the API still holds.
   */
  async verify(token: string, ip: string): Promise<boolean> {
    if (!token || token.length > 4096) return false;
    try {
      const res = await this.fetchImpl(VALIDATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: this.serverKey, token, ip }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 200) return true;
      const body = (await res.json()) as { status?: unknown };
      return body.status === 'ok';
    } catch {
      return true;
    }
  }
}

/** With the captcha, an address may pass up to this many hourly limits; past that even a solved captcha is refused (a farm of solvers). */
const CAPTCHA_CEILING = 10;

/**
 * TS-13 · the admission of an address over its hourly limit, shared by the start of a passage and the entry into a room (PL-27): under the
 * limit — in; over it — the captcha, solved in the browser; without the keys of SmartCaptcha, or over ten limits an hour, — refused.
 */
export async function admitByAddress(captcha: PlayCaptcha | null, o: { recent: number; limit: number; token: unknown; ip: string; refused: string }): Promise<void> {
  if (o.recent < o.limit) return;
  const refused = new HttpException({ error: { code: 'TOO_MANY_REQUESTS', message: o.refused } }, 429);
  if (!captcha || o.recent >= o.limit * CAPTCHA_CEILING) throw refused;
  if (typeof o.token === 'string' && o.token && (await captcha.verify(o.token, o.ip))) return;
  throw new HttpException({ error: { code: 'CAPTCHA_REQUIRED', message: 'Подтвердите, что вы не робот.', captchaKey: captcha.clientKey } }, 429);
}
