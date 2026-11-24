import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ConsentService } from './consent.service.js';
import { type RequestUser } from './session.service.js';

/** How long a «всё принято» answer is trusted before the documents are looked at again (a new edition of a document comes in time). */
const OK_TTL_MS = 60_000;

/** The parts of the API a person who has not accepted the documents yet still needs: signing in and out, the account, the documents. */
const OPEN_SECTIONS = new Set(['auth', 'legal']);

/**
 * A-02 · review P11.7-1, В-2 · the user agreement and the consent to the processing of personal data are required by the server, not only
 * by the page «/onboarding»: until the latest editions are accepted, everything except `auth/*` and `legal/*` answers 403 `CONSENT_REQUIRED`.
 * Runs after AuthGuard; a request without a person (public routes) passes.
 */
@Injectable()
export class ConsentGuard implements CanActivate {
  private readonly ok = new Map<string, number>();

  constructor(private readonly consents: ConsentService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { user?: RequestUser }>();
    const user = req.user;
    // The operator's own staff work under the operator's orders, not under the user agreement (ADR-154).
    if (!user || user.role === 'ADMIN' || user.role === 'MODERATOR') return true;
    const section = req.path.split('/').slice(1, 4).find((p) => OPEN_SECTIONS.has(p));
    if (section) return true;
    const at = this.ok.get(user.id);
    if (at !== undefined && Date.now() - at < OK_TTL_MS) return true;
    const pending = await this.consents.getPendingConsents(user.id);
    if (pending.length > 0) {
      throw new ForbiddenException({ error: { code: 'CONSENT_REQUIRED', message: 'Примите пользовательское соглашение и согласие на обработку персональных данных, чтобы продолжить.' } });
    }
    if (this.ok.size > 50_000) this.ok.clear();
    this.ok.set(user.id, Date.now());
    return true;
  }
}
