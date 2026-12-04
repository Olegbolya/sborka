/** Dependency-injection tokens. */
export const API_CONFIG = Symbol('API_CONFIG');
export const LOGGER = Symbol('LOGGER');
export const ALERTS = Symbol('ALERTS');
export const HEALTH_PROBES = Symbol('HEALTH_PROBES');
export const DB = Symbol('DB');
export const OTP_SENDER = Symbol('OTP_SENDER');
export const CAPTCHA_VERIFIER = Symbol('CAPTCHA_VERIFIER');
export const OAUTH_STATE_STORE = Symbol('OAUTH_STATE_STORE');
export const EMAIL_SENDER = Symbol('EMAIL_SENDER');
export const MEDIA_QUEUE = Symbol('MEDIA_QUEUE');
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
/** ADR-113 · every connected payment provider: refunds and notifications go to the one that took the payment. */
export const PAYMENT_PROVIDERS = Symbol('PAYMENT_PROVIDERS');
export const LINK_REPUTATION = Symbol('LINK_REPUTATION');
export const VK_FETCH = Symbol('VK_FETCH');
/** D-07 · replaces the HTTP call of the webhook (tests). */
export const WEBHOOK_SENDER = Symbol('WEBHOOK_SENDER');
/** TR-19 · where the jobs of time of the rooms go (the BullMQ queue `room-schedule`; a recording sink in tests). */
export const ROOM_SCHEDULE = Symbol('ROOM_SCHEDULE');
