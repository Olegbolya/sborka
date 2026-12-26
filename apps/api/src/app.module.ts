import { type DynamicModule, Module, type Provider } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { type Alerts, type Logger } from '@blokum/observability';
import { type Db, type DbHandle } from '@blokum/db';
import { ACCOUNT_EXPORT_RESPONSES, AccountExportController } from './auth/account-export.controller.js';
import { ACCOUNT_EXPORT_RUNTIME, AccountExportLifecycle, type AccountExportRuntime } from './auth/account-export-lifecycle.js';
import { bindAccountExportRuntime } from './auth/account-export-runtime.js';
import { type ApiConfig } from './config.js';
import { HealthController, type HealthProbes } from './health/health.controller.js';
import { AllExceptionsFilter } from './observability/exception.filter.js';
import type { RoomJobSink } from '@blokum/db';
import { ALERTS, API_CONFIG, CAPTCHA_VERIFIER, EMAIL_SENDER, HEALTH_PROBES, LOGGER, OAUTH_STATE_STORE, OTP_SENDER } from './tokens.js';
import { DatabaseModule } from './database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { CsrfGuard } from './auth/csrf.guard.js';
import { RolesGuard } from './auth/roles.guard.js';
import { ConsentGuard } from './auth/consent.guard.js';
import { SessionService } from './auth/session.service.js';
import { OtpService } from './auth/otp.service.js';
import { OtpController } from './auth/otp.controller.js';
import { OAuthService } from './auth/oauth.service.js';
import { OAuthController } from './auth/oauth.controller.js';
import { DevOAuthController } from './auth/dev-oauth.controller.js';
import { InMemoryOAuthStateStore } from './auth/oauth-state.js';
import { LegalDocumentService } from './auth/legal-document.service.js';
import { ConsentService } from './auth/consent.service.js';
import { ConsentController, LegalController } from './auth/consent.controller.js';
import { AccountService } from './auth/account.service.js';
import { AccountController } from './auth/account.controller.js';
import { AccountMergeService } from './auth/account-merge.service.js';
import { TotpService } from './auth/totp.service.js';
import { AdminLoginController } from './auth/admin-login.controller.js';
import { AdminMfaService } from './auth/admin-mfa.service.js';
import { AdminPasswordService } from './auth/admin-password.service.js';
import { AuditLogService } from './auth/audit-log.service.js';
import type { CaptchaVerifier } from './auth/captcha.js';
import type { OtpSender } from './auth/otp-sender.js';
import type { EmailSender } from './auth/email-sender.js';
import { DevEmailSender } from './auth/email-sender.js';
import { MailModule } from './mail/mail.module.js';
import { MediaModule } from './media/media.module.js';
import { ThemesModule } from './themes/themes.module.js';
import { PlayModule } from './play/play.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { PlansController } from './plans/plans.controller.js';
import { PaymentsModule } from './payments/payments.module.js';
import { type PaymentProvider } from './payments/payment-provider.js';
import { type LinkReputation, YandexSafeBrowsing } from './admin/safe-browsing.js';
import { AdminModule } from './admin/admin.module.js';
import type { IMediaQueue } from './media/media-jobs.js';
import { ProjectsModule } from './projects/projects.module.js';
import { FontsModule } from './fonts/fonts.module.js';
import { LibraryModule } from './library/library.module.js';
import { EditorModule } from './editor/editor.module.js';
import { VkModule } from './vk/vk.module.js';
import type { VkFetch } from './vk/vk.service.js';
import { BoardModule } from './board/board.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import type { WebhookSender } from './webhooks/net.js';

export interface AppDeps {
  logger: Logger;
  alerts: Alerts;
  probes: HealthProbes;
  db: Db;
  /** Explicit handle for isolated export testing. Must back the same database. */
  accountExportHandle?: DbHandle;
  /** Needed only when phone login is on (`config.phoneLogin`). */
  otpSender?: OtpSender;
  captchaVerifier?: CaptchaVerifier;
  /** TS-13 · the requests to SmartCaptcha (replaced in tests). */
  captchaFetch?: typeof fetch;
  /** null — no mail service connected (A-03 answers «почта не подключена»). */
  emailSender?: EmailSender | null;
  /** P4.1: override the BullMQ queue (no-op stub in tests). */
  mediaQueue?: IMediaQueue;
  /** TR-19 · override of the queue of the jobs of time of the rooms (tests record the jobs). */
  roomSchedule?: RoomJobSink;
  /** Extra controllers (used by tests to exercise error handling). */
  extraControllers?: DynamicModule['controllers'];
  extraProviders?: Provider[];
  /** P7.3: override of the payment provider (tests); a list — several connected, the first takes new payments (ADR-113); `null` — payments are off. */
  paymentProvider?: PaymentProvider | PaymentProvider[] | null;
  /** P9.1 (TS-05): reputation of links; `null` — not checked. Default: Yandex Safe Browsing when the key is set. */
  linkReputation?: LinkReputation | null;
  /** D-07: replaces the call to api.vk.com (tests). */
  vkFetch?: VkFetch;
  /** D-07: replaces the HTTP call of project webhooks (tests). */
  webhookSender?: WebhookSender;
}

@Module({})
export class AppModule {
  static register(config: ApiConfig, deps: AppDeps): DynamicModule {
    const production = process.env.NODE_ENV === 'production';
    const exportSettings = config.accountExport;
    const exportHandle = deps.accountExportHandle;
    if (exportSettings && production) throw new Error('Background export is not enabled for production');
    if (exportSettings && (!exportHandle || exportHandle.db !== deps.db)) {
      throw new Error('Background export requires the application database handle');
    }
    // A-03: in production a real mail service is required; until the owner picks one (00-OWNER-DECISIONS §8) there is
    // none, and confirming an address answers «почта не подключена» instead of crashing the API at start.
    const emailSender: EmailSender | null = deps.emailSender !== undefined ? deps.emailSender : production ? null : new DevEmailSender();
    return {
      module: AppModule,
      imports: [DatabaseModule.forRoot(deps.db), AdminModule.register({ alerts: deps.alerts, emailSender, config, probes: deps.probes, linkReputation: deps.linkReputation !== undefined ? deps.linkReputation : config.safeBrowsingKey ? new YandexSafeBrowsing(config.safeBrowsingKey) : null }), AuthModule, MailModule, MediaModule.register(config, deps.mediaQueue), ProjectsModule.register(config.webUrl, config.requireAgeRating === true, config.mediaDir, config.exportsDir), ThemesModule.register(config), PlayModule.register(config, deps.captchaFetch, { logger: deps.logger, ...(deps.roomSchedule ? { schedule: deps.roomSchedule } : {}) }), ReportsModule.register(config), FontsModule.register(config), PaymentsModule.register(config, deps.paymentProvider), LibraryModule.register(config), EditorModule, VkModule.register(config, deps.vkFetch), WebhooksModule.register(config, deps.webhookSender), BoardModule],
      controllers: [
        HealthController,
        ...(config.phoneLogin ? [OtpController] : []),
        OAuthController,
        ConsentController,
        LegalController,
        PlansController,
        AccountController,
        AdminLoginController,
        ...(production ? [] : [DevOAuthController]),
        ...(exportSettings ? [AccountExportController] : []),
        ...(deps.extraControllers ?? []),
      ],
      providers: [
        ...(config.phoneLogin ? [OtpService] : []),
        OAuthService,
        AdminMfaService,
        AdminPasswordService,
        LegalDocumentService,
        ConsentService,
        AccountService,
        ...(exportSettings && exportHandle ? [
          {
            provide: ACCOUNT_EXPORT_RUNTIME,
            inject: [AccountService],
            useFactory: (account: AccountService) => bindAccountExportRuntime(exportHandle, account, {
              root: exportSettings.root,
              pin: { dev: BigInt(exportSettings.slotDev), ino: BigInt(exportSettings.slotIno) },
            }),
          },
          {
            provide: ACCOUNT_EXPORT_RESPONSES,
            inject: [ACCOUNT_EXPORT_RUNTIME],
            useFactory: (runtime: AccountExportRuntime) => runtime.responses,
          },
          AccountExportLifecycle,
        ] : []),
        AccountMergeService,
        TotpService,
        AuditLogService,
        { provide: API_CONFIG, useValue: config },
        { provide: LOGGER, useValue: deps.logger },
        { provide: ALERTS, useValue: deps.alerts },
        { provide: HEALTH_PROBES, useValue: deps.probes },
        ...(config.phoneLogin ? [{ provide: OTP_SENDER, useValue: deps.otpSender }, { provide: CAPTCHA_VERIFIER, useValue: deps.captchaVerifier }] : []),
        { provide: EMAIL_SENDER, useValue: emailSender },
        { provide: OAUTH_STATE_STORE, useValue: new InMemoryOAuthStateStore() },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        // Global guards: CSRF → Auth → Roles → Consent (order matters).
        { provide: APP_GUARD, useFactory: (cfg: ApiConfig, reflector: Reflector) => new CsrfGuard(cfg, reflector), inject: [API_CONFIG, Reflector] },
        { provide: APP_GUARD, useFactory: (svc: SessionService, ref: Reflector) => new AuthGuard(svc, ref), inject: [SessionService, Reflector] },
        { provide: APP_GUARD, useFactory: (ref: Reflector) => new RolesGuard(ref), inject: [Reflector] },
        ...(config.requireConsents ? [{ provide: APP_GUARD, useFactory: (c: ConsentService) => new ConsentGuard(c), inject: [ConsentService] }] : []),
        ...(deps.extraProviders ?? []),
      ],
    };
  }
}
