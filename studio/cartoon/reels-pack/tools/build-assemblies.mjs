import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_COLORS,
  ProjectDocument,
  createBlock,
  createDocument,
  createId,
  createScreen,
  createVariable,
  pdFieldsOf,
  textOf,
} from '../../../../packages/schema/dist/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', 'assemblies');
mkdirSync(OUT_DIR, { recursive: true });

const round = (r) => ({ unit: 'u', tl: r, tr: r, br: r, bl: r });
const solid = (token) => [{ kind: 'solid', color: { token, alpha: 1 } }];

const BRAND_TOKENS = {
  colors: {
    ...DEFAULT_COLORS,
    background: '#FBFAF7',
    surface: '#FFFFFF',
    text: '#1D1B18',
    muted: '#6B665D',
    primary: '#E4572E',
    accent: '#F2C14E',
    border: '#1D1B18',
    danger: '#C23D17',
    success: '#2E7D5A',
  },
  blockDefaults: {
    text: {
      text: {
        size: 22,
        weight: 800,
        align: 'center',
        verticalAlign: 'middle',
        lineHeight: 1.22,
      },
    },
    button: {
      fills: solid('primary'),
      radius: round(18),
      text: {
        size: 19,
        weight: 800,
        align: 'center',
        verticalAlign: 'middle',
        paint: { kind: 'solid', color: { token: 'surface', alpha: 1 } },
      },
    },
    shape: {
      fills: solid('surface'),
      radius: round(16),
    },
    value: {
      text: {
        size: 62,
        weight: 900,
        align: 'center',
        verticalAlign: 'middle',
      },
    },
  },
};

function makeText(text, frame, extra = {}) {
  return createBlock('text', { frame, textLayer: textOf(text), ...extra });
}

function makeButton(label, frame, rules = [], extra = {}) {
  return createBlock('button', {
    name: label,
    frame,
    textLayer: textOf(label),
    rules,
    ...extra,
  });
}

function makeOptionBlocks(options, startY = 0, step = 70, w = 326, h = 58) {
  const optionMeta = [];
  const children = [];
  for (const [i, opt] of options.entries()) {
    const blkId = createId();
    const optId = createId();
    children.push(
      createBlock('shape', {
        id: blkId,
        name: opt.label,
        frame: { x: 0, y: startY + i * step, w, h },
        textLayer: textOf(opt.label),
      }),
    );
    optionMeta.push({
      id: optId,
      blockId: blkId,
      correct: Boolean(opt.correct),
      score: opt.score ?? 0,
      resultTags: opt.tags ?? [],
    });
  }
  return { optionMeta, children };
}

function buildAssembly(title, description, variables, screens, extraMeta = {}) {
  const base = createDocument({ title, description, tokens: BRAND_TOKENS });
  const parsed = ProjectDocument.parse({
    ...base,
    meta: { ...base.meta, title, description, ...extraMeta },
    settings: {
      ...base.settings,
      allowBack: false,
      showProgress: true,
      feedbackMode: 'end',
      audience: 'general',
    },
    variables,
    screens,
  });
  const pdFields = pdFieldsOf(parsed);
  if (pdFields.length > 0) {
    throw new Error(`Сборка «${title}» не должна собирать ПД, найдено: ${pdFields.join(', ')}`);
  }
  return parsed;
}

function buildMozg() {
  const scoreVar = createVariable('Очки_внимания', 'number', 0);
  const startBtnId = createId();

  const intro = createScreen('Старт', {
    kind: 'content',
    blocks: [
      makeText('ТЕСТ СТРУПА · 15 СЕКУНД', { x: 24, y: 110, w: 342, h: 48 }),
      makeText('Жми на ЦВЕТ букв, а не на само слово. 92% спотыкаются на третьем.', {
        x: 24,
        y: 190,
        w: 342,
        h: 120,
      }),
      createBlock('timer', {
        name: 'Таймер',
        frame: { x: 95, y: 340, w: 200, h: 72 },
        props: { mode: 'duration', seconds: 15, format: 'seconds', autoStart: false },
      }),
      makeButton(
        'Начать раунды',
        { x: 55, y: 460, w: 280, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: startBtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: startBtnId },
      ),
    ],
  });

  const roundsData = [
    {
      word: 'СИНИЙ (буквы КРАСНЫЕ)',
      hint: 'Какой ЦВЕТ у слова?',
      opts: [
        { label: 'Красный', correct: true, score: 1 },
        { label: 'Синий', correct: false, score: 0 },
        { label: 'Зелёный', correct: false, score: 0 },
      ],
    },
    {
      word: 'ЗЕЛЁНЫЙ (буквы ЖЁЛТЫЕ)',
      hint: 'Не читай слово — смотри цвет!',
      opts: [
        { label: 'Зелёный', correct: false, score: 0 },
        { label: 'Жёлтый', correct: true, score: 1 },
        { label: 'Чёрный', correct: false, score: 0 },
      ],
    },
    {
      word: 'КРАСНЫЙ (буквы СИНИЕ)',
      hint: 'Раунд-ловушка №3!',
      opts: [
        { label: 'Красный', correct: false, score: 0 },
        { label: 'Оранжевый', correct: false, score: 0 },
        { label: 'Синий', correct: true, score: 1 },
      ],
    },
    {
      word: 'ЖЁЛТЫЙ (буквы ЗЕЛЁНЫЕ)',
      hint: 'Темп выше — держи фокус!',
      opts: [
        { label: 'Зелёный', correct: true, score: 1 },
        { label: 'Жёлтый', correct: false, score: 0 },
        { label: 'Фиолетовый', correct: false, score: 0 },
      ],
    },
    {
      word: 'ЧЁРНЫЙ (буквы ОРАНЖЕВЫЕ)',
      hint: 'Последний рывок!',
      opts: [
        { label: 'Чёрный', correct: false, score: 0 },
        { label: 'Оранжевый', correct: true, score: 1 },
        { label: 'Белый', correct: false, score: 0 },
      ],
    },
  ];

  const roundScreens = roundsData.map((r, idx) => {
    const qId = createId();
    const { optionMeta, children } = makeOptionBlocks(r.opts, 0, 74, 326, 60);
    const rightOpt = optionMeta.find((o) => o.correct);
    return createScreen(`Раунд ${idx + 1}`, {
      kind: 'question',
      blocks: [
        makeText(`Раунд ${idx + 1} из ${roundsData.length} · ${r.hint}`, { x: 24, y: 74, w: 342, h: 64 }),
        makeText(r.word, { x: 24, y: 162, w: 342, h: 92 }),
        createBlock('singleChoice', {
          id: qId,
          name: `Ответ ${idx + 1}`,
          frame: { x: 32, y: 290, w: 326, h: 240 },
          props: { required: true, shuffle: false, autoAdvance: true, options: optionMeta },
          children,
          rules: rightOpt
            ? [
                {
                  id: createId(),
                  when: { kind: 'answer', questionBlockId: qId },
                  if: { kind: 'answer', questionBlockId: qId, op: 'selected', value: rightOpt.id },
                  do: [{ kind: 'setVariable', variableId: scoreVar.id, op: 'add', value: 1 }],
                },
              ]
            : [],
        }),
      ],
    });
  });

  const replayId = createId();
  const result = createScreen('Результат', {
    kind: 'result',
    blocks: [
      makeText('ТВОЙ ИНДЕКС ВНИМАНИЯ (из 5)', { x: 24, y: 110, w: 342, h: 64 }),
      createBlock('value', {
        name: 'Счёт',
        frame: { x: 95, y: 196, w: 200, h: 100 },
        props: { variableId: scoreVar.id, format: 'number' },
      }),
      makeText('5/5 — железная кора. 3–4 — норм. 0–2 — мозг скроллит рилсы на автопилоте.', {
        x: 24,
        y: 320,
        w: 342,
        h: 110,
      }),
      makeText('Собери свой тест или игру без кода бесплатно — blokker.ru', {
        x: 24,
        y: 454,
        w: 342,
        h: 82,
      }),
      makeButton(
        'Пройти ещё раз',
        { x: 55, y: 560, w: 280, h: 62 },
        [
          {
            id: createId(),
            when: { kind: 'tap', source: { kind: 'block', blockId: replayId } },
            do: [
              { kind: 'setVariable', variableId: scoreVar.id, op: 'set', value: 0 },
              { kind: 'goTo', to: 'screen', screenId: intro.id },
            ],
          },
        ],
        { id: replayId },
      ),
    ],
  });

  return buildAssembly(
    'Тест мозга: скорость против цвета',
    'Быстрый интерактивный тест Струпа за 15 секунд без регистрации.',
    [scoreVar],
    [intro, ...roundScreens, result],
  );
}

function buildKnopka() {
  const fleeBtnId = createId();
  const trapBtnId = createId();
  const retryBtnId = createId();
  const backWinBtnId = createId();

  const screenMainId = createId();
  const screenWin = createScreen('Поймали!', {
    kind: 'result',
    blocks: [
      makeText('РЕАКЦИЯ МАНГУСТА!', { x: 24, y: 140, w: 342, h: 64 }),
      makeText('Вы всё-таки поймали кнопку «ДА»! Официально разрешаем закрыть ноутбук в пятницу.', {
        x: 24,
        y: 230,
        w: 342,
        h: 130,
      }),
      makeText('Собрано из одного поведения «Убегает» в Блоккере. Отправьте ловушку коллеге — или соберите свою на blokker.ru', {
        x: 24,
        y: 390,
        w: 342,
        h: 120,
      }),
      makeButton(
        'Сыграть заново',
        { x: 55, y: 545, w: 280, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: backWinBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenMainId }] }],
        { id: backWinBtnId },
      ),
    ],
  });

  const screenTrap = createScreen('Ловушка', {
    kind: 'content',
    blocks: [
      makeText('ПОПАЛИСЬ!', { x: 24, y: 140, w: 342, h: 64 }),
      makeText('Отдел кадров записал: вы добровольно вызвались дежурить в субботу и поливать фикус.', {
        x: 24,
        y: 230,
        w: 342,
        h: 130,
      }),
      makeButton(
        'Отменить! Поймать «ДА»',
        { x: 45, y: 420, w: 300, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: retryBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenMainId }] }],
        { id: retryBtnId },
      ),
    ],
  });

  const screenMain = createScreen('Заявление', {
    id: screenMainId,
    kind: 'content',
    blocks: [
      makeText('ЗАЯВЛЕНИЕ НА ПЯТНИЦУ', { x: 24, y: 92, w: 342, h: 52 }),
      makeText('Отпустить вас домой в 14:00 с сохранением премии?', { x: 24, y: 162, w: 342, h: 108 }),
      makeButton(
        'ДА, ИДУ ДОМОЙ!',
        { x: 65, y: 318, w: 260, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: fleeBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenWin.id }] }],
        {
          id: fleeBtnId,
          behaviors: [{ kind: 'flee', distance: 135, speed: 1.6, times: 5 }],
        },
      ),
      makeButton(
        'Я обожаю работать в выходные',
        { x: 35, y: 520, w: 320, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: trapBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenTrap.id }] }],
        { id: trapBtnId },
      ),
    ],
  });

  return buildAssembly(
    'Заявление на пятницу: нажми «ДА»',
    'Интерактивная ловушка с убегающей кнопкой — проверь реакцию и отправь коллеге.',
    [],
    [screenMain, screenTrap, screenWin],
  );
}

function buildDetektor() {
  const coldVar = createVariable('Индекс_расчёта', 'number', 0);

  const q1Id = createId();
  const q1 = makeOptionBlocks(
    [
      { label: 'Одолжу всё — как откажешь?', score: 1, tags: ['удобный'] },
      { label: 'Скину часть, чтобы не ссориться', score: 2, tags: ['баланс'] },
      { label: 'Дам только под расписку и срок', score: 3, tags: ['стратег'] },
      { label: '«У меня вклад, снимать нельзя»', score: 4, tags: ['холодный'] },
    ],
    0,
    72,
  );
  const s1 = createScreen('Ситуация 1', {
    kind: 'question',
    blocks: [
      makeText('СИТУАЦИЯ 1 ИЗ 3', { x: 24, y: 74, w: 342, h: 42 }),
      makeText('Знакомый просит 30 000 ₽ «до пятницы». Вы знаете, что он забывчив.', { x: 24, y: 130, w: 342, h: 112 }),
      createBlock('singleChoice', {
        id: q1Id,
        name: 'Деньги в долг',
        frame: { x: 32, y: 274, w: 326, h: 300 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q1.optionMeta },
        children: q1.children,
        rules: q1.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q1Id },
          if: { kind: 'answer', questionBlockId: q1Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: coldVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const q2Id = createId();
  const q2 = makeOptionBlocks(
    [
      { label: 'Останусь — неудобно подвести', score: 1, tags: ['удобный'] },
      { label: 'Помогу на час и уйду', score: 2, tags: ['баланс'] },
      { label: 'Соглашусь за отгул в пятницу', score: 3, tags: ['стратег'] },
      { label: '«У меня планы, до завтра»', score: 4, tags: ['холодный'] },
    ],
    0,
    72,
  );
  const s2 = createScreen('Ситуация 2', {
    kind: 'question',
    blocks: [
      makeText('СИТУАЦИЯ 2 ИЗ 3', { x: 24, y: 74, w: 342, h: 42 }),
      makeText('В 18:55 коллега кидает срочный файл: «Помоги, там на пять минут!»', { x: 24, y: 130, w: 342, h: 112 }),
      createBlock('singleChoice', {
        id: q2Id,
        name: 'Правка в 18:55',
        frame: { x: 32, y: 274, w: 326, h: 300 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q2.optionMeta },
        children: q2.children,
        rules: q2.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q2Id },
          if: { kind: 'answer', questionBlockId: q2Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: coldVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const q3Id = createId();
  const nextS3Id = createId();
  const s3 = createScreen('Ситуация 3 · Закрытая', {
    kind: 'question',
    blocks: [
      makeText('СИТУАЦИЯ 3 · РЕШАЮЩАЯ', { x: 24, y: 80, w: 342, h: 46 }),
      makeText('Насколько легко вы говорите «НЕТ» без объяснений и чувства вины?', { x: 24, y: 146, w: 342, h: 116 }),
      createBlock('scale', {
        id: q3Id,
        name: 'Легко сказать нет',
        frame: { x: 32, y: 310, w: 326, h: 110 },
        props: {
          variant: 'slider',
          min: 1,
          max: 10,
          step: 1,
          labels: { min: 'Сложно (1)', max: 'Легко (10)' },
          required: true,
        },
      }),
      makeButton(
        'Открыть мой архетип',
        { x: 45, y: 470, w: 300, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: nextS3Id } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: nextS3Id, props: { requiresAnswers: true } },
      ),
    ],
  });

  const sResult = createScreen('Твой тип', {
    kind: 'result',
    blocks: [
      makeText('ТВОЙ БАЛЛ СТРАТЕГА (из 8)', { x: 24, y: 92, w: 342, h: 58 }),
      createBlock('value', {
        name: 'Индекс',
        frame: { x: 95, y: 170, w: 200, h: 100 },
        props: { variableId: coldVar.id, format: 'number' },
      }),
      makeText('2–3: «Удобный» (89%) · 4–6: «Дипломат» · 7–8: «Холодный стратег» (11%).', {
        x: 24,
        y: 300,
        w: 342,
        h: 112,
      }),
      makeText('Соберите свой психологический тест за 3 минуты без кода — blokker.ru', {
        x: 24,
        y: 448,
        w: 342,
        h: 92,
      }),
    ],
  });

  return buildAssembly(
    'Детектор решений: кто ты в деньгах',
    'Три острых вопроса про деньги и границы — узнай свой архетип без регистрации.',
    [coldVar],
    [s1, s2, s3, sResult],
  );
}

function buildSchet() {
  const gullVar = createVariable('Индекс_чайки', 'number', 0);

  const q1Id = createId();
  const q1 = makeOptionBlocks(
    [
      { label: 'Беру чай и плачу за свой чай', score: 0, tags: ['адекват'] },
      { label: 'Делим поровну — ладно, проехали', score: 1, tags: ['спонсор'] },
      { label: '«Ой, а давай скинемся по-братски!»', score: 3, tags: ['чайка'] },
      { label: 'Выхожу в туалет, когда несут чек', score: 5, tags: ['мегачайка'] },
    ],
    0,
    72,
  );
  const s1 = createScreen('Вопрос 1', {
    kind: 'question',
    blocks: [
      makeText('КТО В КОМПАНИИ ЧАЙКА?', { x: 24, y: 74, w: 342, h: 48 }),
      makeText('Счёт 12 400 ₽. Твой заказ — чай за 200 ₽. Сосед брал рибай и три коктейля.', { x: 24, y: 138, w: 342, h: 110 }),
      createBlock('singleChoice', {
        id: q1Id,
        name: 'Счёт поровну',
        frame: { x: 32, y: 278, w: 326, h: 300 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q1.optionMeta },
        children: q1.children,
        rules: q1.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q1Id },
          if: { kind: 'answer', questionBlockId: q1Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: gullVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const swId = createId();
  const s2BtnId = createId();
  const s2 = createScreen('Свайп', {
    kind: 'question',
    blocks: [
      makeText('ВОПРОС 2 · БЫСТРЫЙ СВАЙП', { x: 24, y: 80, w: 342, h: 44 }),
      makeText('Как правильно закрывать общий счёт в кафе?', { x: 24, y: 146, w: 342, h: 96 }),
      createBlock('swipe', {
        id: swId,
        name: 'Способ оплаты',
        frame: { x: 32, y: 278, w: 326, h: 180 },
        props: { leftLabel: 'Поровну!', rightLabel: 'Каждый за своё', buttons: true, required: true },
        rules: [
          {
            id: createId(),
            when: { kind: 'swipe', direction: 'left', on: { kind: 'block', blockId: swId } },
            do: [{ kind: 'setVariable', variableId: gullVar.id, op: 'add', value: 2 }],
          },
        ],
      }),
      makeButton(
        'Дальше',
        { x: 65, y: 500, w: 260, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: s2BtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: s2BtnId },
      ),
    ],
  });

  const scId = createId();
  const s3BtnId = createId();
  const s3 = createScreen('Шкала', {
    kind: 'question',
    blocks: [
      makeText('ОЦЕНИ НАГЛОСТЬ ДРУГА', { x: 24, y: 92, w: 342, h: 48 }),
      makeText('Как часто он говорит «Потом переведу на карту»?', { x: 24, y: 162, w: 342, h: 96 }),
      createBlock('scale', {
        id: scId,
        name: 'Шкала наглости',
        frame: { x: 32, y: 300, w: 326, h: 110 },
        props: { variant: 'emoji', min: 1, max: 5, step: 1, required: true },
      }),
      makeButton(
        'Посчитать индекс чайки',
        { x: 45, y: 468, w: 300, h: 64 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: s3BtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: s3BtnId },
      ),
    ],
  });

  const res = createScreen('Вердикт', {
    kind: 'result',
    blocks: [
      makeText('ИНДЕКС ЧАЙКИ В ЧАТЕ', { x: 24, y: 96, w: 342, h: 52 }),
      createBlock('value', {
        name: 'Балл чайки',
        frame: { x: 95, y: 170, w: 200, h: 100 },
        props: { variableId: gullVar.id, format: 'number' },
      }),
      makeText('0: Святой казначей · 1–3: Тихий спонсор · 4+: Опасная чайка с рибаем.', {
        x: 24,
        y: 300,
        w: 342,
        h: 110,
      }),
      makeText('Скинь ссылку в чат компании — и проверьте всех! Собрано на blokker.ru', {
        x: 24,
        y: 446,
        w: 342,
        h: 92,
      }),
    ],
  });

  return buildAssembly(
    'Счёт в кафе: кто в компании чайка?',
    'Шуточный интерактивный тест для чата друзей про делёжку счёта поровну.',
    [gullVar],
    [s1, s2, s3, res],
  );
}

const items = [
  { slug: 'mozg', reelId: 'reel01', doc: buildMozg(), category: 'Игры и тесты' },
  { slug: 'knopka', reelId: 'reel02', doc: buildKnopka(), category: 'Юмор и приколы' },
  { slug: 'detektor', reelId: 'reel03', doc: buildDetektor(), category: 'Психология' },
  { slug: 'schet', reelId: 'reel04', doc: buildSchet(), category: 'Для чата друзей' },
];

const payloads = [];
for (const item of items) {
  const path = join(OUT_DIR, `${item.slug}.json`);
  writeFileSync(path, JSON.stringify(item.doc, null, 2), 'utf8');
  payloads.push({
    slug: item.slug,
    reelId: item.reelId,
    name: item.doc.meta.title,
    category: item.category,
    accessPoints: [`qr-${item.reelId}`, `ig-${item.reelId}`, `yt-${item.reelId}`],
    targetQrUrl: `https://blokker.ru/s/${item.slug}?p=qr-${item.reelId}`,
    screensCount: item.doc.screens.length,
    blocksCount: item.doc.screens.reduce((acc, s) => acc + s.blocks.length, 0),
    documentFile: `assemblies/${item.slug}.json`,
  });
  console.log(`OK ${item.slug}.json (${item.doc.screens.length} экранов, ПД: 0)`);
}

writeFileSync(join(OUT_DIR, 'publish-payloads.json'), JSON.stringify(payloads, null, 2), 'utf8');
console.log(`OK publish-payloads.json (${payloads.length} сборок)`);
