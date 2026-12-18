// node scripts/assistant-cost.mjs [local] [short] [draft] [RUB/USD]
const [local = 7000, short = 2000, draft = 1000, usd = 90] = process.argv.slice(2).map(Number);
if (![local, short, draft].every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(usd) || usd <= 0) {
  throw new Error('Укажите три целых неотрицательных количества и положительный курс рубля за доллар.');
}
const rates = [
  ['Alice AI LLM Flash', 0.1, 0.2],
  ['Qwen4 35B A3B', 0.1, 0.3],
  ['DeepSeek V4.1 Flash (Яндекс)', 0.3, 0.5],
  ['DeepSeek напрямую, вне пика', 0.15 * usd / 1000, 0.6 * usd / 1000],
  ['DeepSeek напрямую, пик', 0.30 * usd / 1000, 1.2 * usd / 1000],
];
console.table(rates.map(([model, input, output]) => {
  const answer = 1.5 * input + 0.3 * output;
  const creation = 3 * input + 1.5 * output;
  return { model, 'ответ ₽': answer.toFixed(5), 'черновик ₽': creation.toFixed(5),
    'итого ₽': (short * answer + draft * creation).toFixed(2),
    'без поиска ₽': ((local + short) * answer + draft * creation).toFixed(2) };
}));
