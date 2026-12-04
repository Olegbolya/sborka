import { linkProblem } from './links.js';
import { type CompiledTerm, findTerms } from './match.js';

/** B-27 · the longest message of the feed of a room. */
export const CHAT_MESSAGE_MAX = 1000;
/** B-27 · one message of a member every 2 s. */
export const CHAT_MESSAGE_EVERY_MS = 2000;

/** Links in a message: with a scheme, starting with «www.», or a bare «имя.зона/путь» (a latin zone or «рф»). */
const LINK_RE = /(?:https?:\/\/|www\.)[^\s<>«»"]+|(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}-]{2,}\.)+(?:[a-z]{2,24}|рф)(?:\/[^\s<>«»"]*)?(?![\p{L}\p{N}])/giu;

/** The links a message holds, each as an address with a scheme, for the checks of TS-05. */
export function chatLinks(text: string): string[] {
  return [...text.matchAll(LINK_RE)].map((m) => {
    const raw = m[0].replace(/[.,!?;:)]+$/u, '');
    return /^https?:\/\//iu.test(raw) ? raw : `https://${raw}`;
  });
}

const LINK_REASONS = {
  SHORTENER: 'ссылки через сервисы сокращения ссылок отправлять нельзя — настоящий адрес скрыт',
  IP_ADDRESS: 'ссылки на адрес из цифр вместо названия сайта отправлять нельзя',
  BLOCKED_DOMAIN: 'этот сайт в списке запрещённых',
  NOT_A_WEB_LINK: 'ссылка записана неверно',
} as const;

/**
 * B-27 · what is wrong with a message of a member before it reaches the others (stop words and links — as the check before publishing,
 * §10.9): the reason in Russian, or null when it may go. `stops` — the compiled stop words of the admin; `blocked` — the stop-list of sites.
 */
export function chatMessageProblem(text: string, stops: readonly CompiledTerm[], blocked: readonly string[]): string | null {
  if (text.length === 0) return 'Напишите сообщение.';
  if (text.length > CHAT_MESSAGE_MAX) return `Сообщение слишком длинное: не больше ${CHAT_MESSAGE_MAX} знаков.`;
  const hit = findTerms(text, stops)[0];
  if (hit) return `Сообщение не отправлено: в нём есть слово, которое нельзя использовать в игре («${hit.text}»). Уберите его.`;
  for (const url of chatLinks(text)) {
    const problem = linkProblem(url, blocked);
    if (problem) return `Сообщение не отправлено: ${LINK_REASONS[problem]} (${url.replace(/^https:\/\//u, '')}).`;
  }
  return null;
}
