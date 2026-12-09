/*
 * AD-03, docs/06-TRUST-SAFETY.md §5 · what a moderator can do and the reasons (templates) to give for it. Plain data and
 * no schema parser, so the admin pages and the API read the same lists.
 */
export const MODERATION_ACTIONS = ['WARN', 'UNPUBLISH', 'BLOCK_PROJECT', 'BLOCK_MEDIA', 'BLOCK_USER', 'LEGAL_HOLD', 'RELEASE_HOLD', 'RESTORE'] as const;
export type ModerationActionKind = (typeof MODERATION_ACTIONS)[number];

export const MODERATION_TARGETS = ['PROJECT', 'MEDIA', 'USER'] as const;
export type ModerationTargetKind = (typeof MODERATION_TARGETS)[number];

/** Which actions fit which target. */
export const ACTIONS_BY_TARGET: Record<ModerationTargetKind, readonly ModerationActionKind[]> = {
  PROJECT: ['WARN', 'UNPUBLISH', 'BLOCK_PROJECT', 'LEGAL_HOLD', 'RELEASE_HOLD', 'RESTORE'],
  MEDIA: ['BLOCK_MEDIA', 'RESTORE'],
  USER: ['WARN', 'BLOCK_USER', 'LEGAL_HOLD', 'RELEASE_HOLD', 'RESTORE'],
};

export const MODERATION_ACTION_LABELS: Record<ModerationActionKind, string> = {
  WARN: 'Предупредить',
  UNPUBLISH: 'Снять с публикации',
  BLOCK_PROJECT: 'Заблокировать сборку',
  BLOCK_MEDIA: 'Заблокировать файл',
  BLOCK_USER: 'Заблокировать аккаунт',
  LEGAL_HOLD: 'Юридическое хранение',
  RELEASE_HOLD: 'Снять юридическое хранение',
  RESTORE: 'Восстановить',
};

export interface ModerationReason {
  code: string;
  /** Short name in the select. */
  label: string;
  /** The text the creator gets; the moderator's comment is added under it. */
  message: string;
}

/** Reason templates (AD-03). The code is kept in `moderation_actions.reason_code`. */
export const MODERATION_REASONS: readonly ModerationReason[] = [
  { code: 'A1', label: 'A1 · Сексуальные материалы с детьми', message: 'Материал нарушает правила допустимого контента (категория A1).' },
  { code: 'A2', label: 'A2 · Обман ради паролей и данных карт', message: 'Сборка выманивает пароли, коды из СМС или данные карт (категория A2).' },
  { code: 'A3', label: 'A3 · Мошенничество', message: 'Сборка похожа на мошенничество: фальшивые розыгрыши, требование оплаты за «выигрыш» (категория A3).' },
  { code: 'A4', label: 'A4 · Экстремизм и терроризм', message: 'Материал содержит призывы, запрещённые законом (категория A4).' },
  { code: 'A5', label: 'A5 · Угрозы и насилие', message: 'Материал содержит угрозы или призывы к насилию (категория A5).' },
  { code: 'A6', label: 'A6 · Вредоносные программы', message: 'Сборка ведёт на вредоносные программы или содержит их (категория A6).' },
  { code: 'B1', label: 'B1 · Наркотики', message: 'Материал пропагандирует наркотики или их продажу (категория B1).' },
  { code: 'B2', label: 'B2 · Самоубийства', message: 'Материал содержит способы самоубийства или призывы к нему (категория B2).' },
  { code: 'B3', label: 'B3 · Азартные игры', message: 'Сборка продвигает азартные игры со ставками (категория B3).' },
  { code: 'B4', label: 'B4 · Откровенный контент', message: 'Сборка содержит откровенный сексуальный контент (категория B4).' },
  { code: 'B5', label: 'B5 · Чужие данные и травля', message: 'В сборке чужие персональные данные, травля или интимные изображения без согласия (категория B5).' },
  { code: 'B6', label: 'B6 · Авторские права', message: 'Сборка использует чужие материалы без разрешения правообладателя (категория B6).' },
  { code: 'B7', label: 'B7 · Выдаёт себя за другого', message: 'Сборка выдаёт себя за другого человека или организацию (категория B7).' },
  { code: 'B8', label: 'B8 · Реклама без пометки', message: 'Реклама в сборке не помечена (категория B8): добавьте пометку «Реклама» и данные рекламодателя.' },
  { code: 'B10', label: 'B10 · Спам', message: 'Сборка похожа на спам (категория B10).' },
  { code: 'C', label: 'C · Другое', message: 'Сборка нарушает правила сервиса.' },
  { code: 'AUTO_P0', label: 'Автоматически · тяжёлая жалоба', message: 'Сборка временно снята с публикации до проверки модератором: на неё поступила жалоба о тяжёлом нарушении.' },
  { code: 'AUTO_REVIEW', label: 'Автоматически · проверка перед публикацией', message: 'Сборка ждёт проверки модератором: в ней есть слова или ссылки, которые мы смотрим вручную, пока аккаунт новый. Обычно это занимает не больше суток.' },
  { code: 'APPEAL_GRANTED', label: 'Обжалование удовлетворено', message: 'Мы пересмотрели решение и восстановили доступ.' },
  { code: 'MISTAKE', label: 'Жалоба не подтвердилась', message: 'Проверка не нашла нарушения, доступ восстановлен.' },
  { code: 'OTHER', label: 'Другая причина', message: 'Решение принято модератором.' },
];

export const findModerationReason = (code: string): ModerationReason | undefined => MODERATION_REASONS.find((r) => r.code === code);

/** After this many hours the moderator who made a decision may review the appeal against it themselves (§5). */
export const APPEAL_SELF_REVIEW_HOURS = 24;

/** Hours the moderators have to answer a copyright holder's notice (§4.3, 149-ФЗ ст. 15.7). */
export const COPYRIGHT_CLAIM_HOURS = 24;

/** P8.5 · 152-ФЗ ст. 14, 20: the answer to a person's request — 10 working days, once extended by 5 with a reason. */
export const DATA_REQUEST_WORKING_DAYS = 10;
export const DATA_REQUEST_EXTENSION_DAYS = 5;
export const DATA_REQUEST_KINDS = [
  { code: 'ACCESS', label: 'Узнать, какие мои данные обрабатываются' },
  { code: 'DELETE', label: 'Удалить мои данные' },
  { code: 'WITHDRAW', label: 'Отозвать согласие на обработку' },
] as const;
export type DataRequestKind = (typeof DATA_REQUEST_KINDS)[number]['code'];

/** P8.7 · 436-ФЗ: the age category a creator must choose before publishing; 18 also puts the «18+» question before the start. */
export const AGE_RATINGS = [0, 6, 12, 16, 18] as const;
export type AgeRating = (typeof AGE_RATINGS)[number];

/**
 * D6 · the date from which the current edition of the terms of the processing (`legal/dpa.md`) is in force. Acceptance given before it
 * was given to the earlier edition: the creator accepts the new one again before publishing or starting a game. A new edition of the terms
 * moves this date.
 */
export const DPA_EDITION_AT = new Date('2026-12-09T00:00:00+03:00');

/** True when the acceptance of the terms of the processing was given to the current edition. */
export const dpaAcceptedCurrent = (acceptedAt: Date | null | undefined): boolean => !!acceptedAt && acceptedAt.getTime() >= DPA_EDITION_AT.getTime();

/** 05-LEGAL.md §5 · retention terms. Years are counted by the calendar, days by 24 hours. */
export const RETENTION = {
  /** Deleted projects and accounts, and the media of deleted projects: restorable for so many days, then removed for good. */
  deletedDays: 30,
  /** The consent journal: the term of the consent (until it is withdrawn or the subject is deleted) and so many years more. */
  consentYearsAfter: 3,
  /** Orders and payments. */
  ordersYears: 5,
  /** The audit journal of administrators. */
  auditYears: 3,
  /** P8.9 · the journal of the organizer of dissemination: facts of message transfer — three years, the content of messages — six months. */
  oriMetaYears: 3,
  oriContentDays: 183,
  /** The journal of sign-ins (hash of the IP address, device). */
  loginsYears: 1,
  /** Complaints, claims of right holders and requests of data subjects: a year after they were closed (the Policy, §3). */
  appealsYears: 1,
  /** Requests of sign-in codes hold the phone number: kept a day, enough for the limits of frequency (TS-30). */
  otpDays: 1,
  /** D-25 · the data of a room (names, messages, journal) are kept so many days after the game ends, then destroyed (the owner and the lawyer confirm the term). */
  roomDays: 30,
  /** D-25 · a game nobody played for so many days is finished by the system (then kept `roomDays` and destroyed): no data of members lies without an end. */
  roomIdleDays: 30,
} as const;

/** The date `years` calendar years before `now`. */
export function yearsAgo(now: Date, years: number): Date {
  const d = new Date(now.getTime());
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d;
}

/** The alerts before a legal term runs out (05-LEGAL.md §7): six hours and one hour. */
export const DEADLINE_ALERT_HOURS = [6, 1] as const;

/**
 * Нерабочие праздничные дни России с учётом переносов (ст. 112 ТК РФ; постановления Правительства от 24.09.2025 № 1466 для 2026 года
 * и от 17.09.2026 № 1187 для 2027 года), даты по московскому времени. На годы, которых здесь нет, учитываются только суббота и
 * воскресенье — срок тогда может выйти только раньше законного, не позже. Каждый год добавляют после выхода постановления.
 */
export const NON_WORKING_DAYS: ReadonlySet<string> = new Set([
  // 2026
  ...['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'].map((d) => `2026-01-${d}`),
  '2026-02-23', '2026-03-09', '2026-05-01', '2026-05-11', '2026-06-12', '2026-11-04', '2026-12-31',
  // 2027
  ...['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((d) => `2027-01-${d}`),
  '2027-02-22', '2027-02-23', '2027-03-08', '2027-05-03', '2027-05-10', '2027-06-14', '2027-11-04', '2027-11-05', '2027-12-31',
]);

/** Рабочие субботы, назначенные переносом (в 2026 их нет). */
export const WORKING_SATURDAYS: ReadonlySet<string> = new Set(['2027-02-20']);

/** Рабочий ли день: учитываются выходные, праздники и перенесённые рабочие субботы. Дата — по московскому времени. */
export function isWorkingDay(date: Date): boolean {
  const msk = new Date(date.getTime() + 3 * 3_600_000);
  const key = msk.toISOString().slice(0, 10);
  const weekday = msk.getUTCDay();
  if (NON_WORKING_DAYS.has(key)) return false;
  if (weekday === 6) return WORKING_SATURDAYS.has(key);
  return weekday !== 0;
}

/** The date `days` working days after `from`, by Moscow time, without weekends, public holidays and transferred days off. */
export function addWorkingDays(from: Date, days: number): Date {
  const d = new Date(from.getTime());
  let left = days;
  while (left > 0) {
    d.setTime(d.getTime() + 86_400_000);
    if (isWorkingDay(d)) left -= 1;
  }
  return d;
}

/** AD-07 · emergency switches (§7): the key and the words shown in the admin. */
export const FEATURE_FLAGS = [
  { key: 'REGISTRATION_ENABLED', label: 'Регистрация новых пользователей' },
  { key: 'UPLOADS_ENABLED', label: 'Загрузка файлов' },
  { key: 'PUBLISHING_ENABLED', label: 'Публикация сборок' },
  { key: 'PLAYER_ENABLED', label: 'Прохождение сборок (плеер)' },
  { key: 'EXTERNAL_LINKS_ENABLED', label: 'Переходы по внешним ссылкам' },
  { key: 'SMS_ENABLED', label: 'Отправка СМС' },
  /** P8.9 · the mode of the organizer of dissemination of information (149-ФЗ ст. 10.1): off until the owner decides after a consultation. */
  { key: 'ORI_MODE', label: 'Режим ОРИ: журнал передачи сообщений', off: true },
] as const;
/** A switch that was never touched is on, except the ones marked `off` (they are modes, not emergency stops). */
export const flagDefault = (key: string): boolean => !FEATURE_FLAGS.some((f) => f.key === key && 'off' in f && f.off);
export type FeatureFlagKey = (typeof FEATURE_FLAGS)[number]['key'];
