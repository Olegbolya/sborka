import { FAQ, HELP } from './content';

const aliases: Record<string, string> = {
  lessons: 'обучение уроки подсказки',
  start: 'создать начало вход регистрация предпросмотр',
  share: 'опубликовать публикация поделиться отправить ссылка qr куар приглашение',
  scenarios: 'анимация правило сценарии перетаскивание',
  answers: 'результаты ответы статистика итоги прохождения',
  complaints: 'жалоба пожаловаться нарушение',
};
const ignored = new Set('как где что это кто могу мне хочу можно сделать посмотреть найти сборку сборки сборка блоккер для или есть'.split(' '));
function words(text: string) {
  return text.toLowerCase().replaceAll('ё', 'е').split(/[^а-яa-z0-9]+/).filter((w) => (w.length >= 3 || w === 'qr' || w === 'vk') && !ignored.has(w));
}

const index = [
  ...HELP.map(({ id, title, steps }) => ({ id, title, answer: steps.join(' '), keywords: aliases[id] ?? '' })),
  ...FAQ.map(({ q, a }) => ({ id: '', title: q, answer: a, keywords: '' })),
].map(({ id, title, answer, keywords }) => ({
  id, title, answer, labels: words(title + ' ' + keywords), body: words(answer),
}));

export function searchHelp(query: string) {
  const tokens = [...new Set(words(query.slice(0, 180)))];
  return index.map((entry) => {
    const score = tokens.reduce((sum, token) => {
      const match = (word: string) => word === token || (token.length >= 5 && word.startsWith(token.slice(0, 5)));
      return sum + (entry.labels.some(match) ? 3 : entry.body.some(match) ? 1 : 0);
    }, 0);
    return { ...entry, score };
  }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
}
