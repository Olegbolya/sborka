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
  validateDocument,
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
  const errors = validateDocument(parsed).filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new Error(`Сборка «${title}» содержит ошибки валидации: ${JSON.stringify(errors)}`);
  }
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

function buildSekunda() {
  const hitsVar = createVariable('Попадания', 'number', 0);
  const startBtnId = createId();

  const intro = createScreen('Старт', {
    kind: 'content',
    blocks: [
      makeText('ПОЙМАЙ РОВНО 5.00 ВСЛЕПУЮ', { x: 24, y: 92, w: 342, h: 64 }),
      makeText('Лишь 0.4% попадают с первой попытки. Проверь своё чувство времени — 3 раунда!', {
        x: 24,
        y: 184,
        w: 342,
        h: 112,
      }),
      createBlock('timer', {
        name: 'Эталон',
        frame: { x: 95, y: 332, w: 200, h: 72 },
        props: { mode: 'duration', seconds: 5, format: 'seconds', autoStart: false },
      }),
      makeButton(
        'Начать раунд 1',
        { x: 55, y: 454, w: 280, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: startBtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: startBtnId },
      ),
    ],
  });

  const roundDefs = [
    {
      title: 'РАУНД 1 ИЗ 3 · 5 СЕКУНД',
      prompt: 'Мысленно отсчитай 5.00 с. Когда будешь уверен — жми «СТОП»!',
      timerSec: 5,
      opts: [
        { label: 'Остановил на 4.90–5.10 (снайпер!)', score: 1, correct: true },
        { label: 'Поторопился (меньше 4.5 с)', score: 0, correct: false },
        { label: 'Передержал (больше 5.5 с)', score: 0, correct: false },
      ],
    },
    {
      title: 'РАУНД 2 ИЗ 3 · ТЕМП 3 СЕК',
      prompt: 'Закрой глаза и посчитай ровно 3 секунды без часов.',
      timerSec: 3,
      opts: [
        { label: 'Раньше времени (быстрее 2.6 с)', score: 0, correct: false },
        { label: 'Почти идеально (2.8–3.2 с)', score: 1, correct: true },
        { label: 'Позже (дольше 3.4 с)', score: 0, correct: false },
      ],
    },
    {
      title: 'РАУНД 3 ИЗ 3 · СКОРОСТНОЙ 7 СЕК',
      prompt: 'Финальный рывок: проверь внутренний метроном на 7 секундах.',
      timerSec: 7,
      opts: [
        { label: 'Спешу (раньше 6.3 с)', score: 0, correct: false },
        { label: 'Опаздываю (позже 7.7 с)', score: 0, correct: false },
        { label: 'Точно в цель (6.6–7.4 с)', score: 1, correct: true },
      ],
    },
  ];

  const rounds = roundDefs.map((r, idx) => {
    const tId = createId();
    const stopBtnId = createId();
    const qId = createId();
    const { optionMeta, children } = makeOptionBlocks(r.opts, 0, 68, 326, 56);
    const rightOpt = optionMeta.find((o) => o.correct);
    return createScreen(`Раунд ${idx + 1}`, {
      kind: 'question',
      blocks: [
        makeText(r.title, { x: 24, y: 66, w: 342, h: 48 }),
        makeText(r.prompt, { x: 24, y: 122, w: 342, h: 78 }),
        createBlock('timer', {
          id: tId,
          name: `Таймер ${idx + 1}`,
          frame: { x: 95, y: 208, w: 200, h: 64 },
          props: { mode: 'duration', seconds: r.timerSec, format: 'seconds', autoStart: true },
        }),
        makeButton(
          'СТОП!',
          { x: 95, y: 284, w: 200, h: 52 },
          [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: stopBtnId } }, do: [{ kind: 'timer', timerBlockId: tId, command: 'stop' }] }],
          { id: stopBtnId },
        ),
        makeText('Оцени свой результат:', { x: 24, y: 350, w: 342, h: 36 }),
        createBlock('singleChoice', {
          id: qId,
          name: `Точность ${idx + 1}`,
          frame: { x: 32, y: 396, w: 326, h: 210 },
          props: { required: true, shuffle: false, autoAdvance: true, options: optionMeta },
          children,
          rules: rightOpt
            ? [
                {
                  id: createId(),
                  when: { kind: 'answer', questionBlockId: qId },
                  if: { kind: 'answer', questionBlockId: qId, op: 'selected', value: rightOpt.id },
                  do: [{ kind: 'setVariable', variableId: hitsVar.id, op: 'add', value: 1 }],
                },
              ]
            : [],
        }),
      ],
    });
  });

  const replayId = createId();
  const res = createScreen('Результат', {
    kind: 'result',
    blocks: [
      makeText('ТОЧНЫХ ПОПАДАНИЙ (из 3)', { x: 24, y: 100, w: 342, h: 56 }),
      createBlock('value', {
        name: 'Счёт попаданий',
        frame: { x: 95, y: 178, w: 200, h: 100 },
        props: { variableId: hitsVar.id, format: 'number' },
      }),
      makeText('3/3 — внутренние атомные часы! 1–2 — отличный ритм. 0 — пора спать.', {
        x: 24,
        y: 304,
        w: 342,
        h: 106,
      }),
      makeText('Скинь другу на дуэль или скопируй себе сборку на blokker.ru', {
        x: 24,
        y: 438,
        w: 342,
        h: 82,
      }),
      makeButton(
        'Повторить вызов',
        { x: 55, y: 546, w: 280, h: 62 },
        [
          {
            id: createId(),
            when: { kind: 'tap', source: { kind: 'block', blockId: replayId } },
            do: [
              { kind: 'setVariable', variableId: hitsVar.id, op: 'set', value: 0 },
              { kind: 'goTo', to: 'screen', screenId: intro.id },
            ],
          },
        ],
        { id: replayId },
      ),
    ],
  });

  return buildAssembly(
    'Поймай ровно 5.00 вслепую',
    'Тест на чувство времени: 3 раунда с таймером без регистрации.',
    [hitsVar],
    [intro, ...rounds, res],
  );
}

function buildDolg() {
  const mainId = createId();
  const payBtnId = createId();
  const fleeBtnId = createId();
  const againBtnId = createId();

  const screenWin = createScreen('Оплачено!', {
    kind: 'result',
    blocks: [
      makeText('КРАСАВЧИК!', { x: 24, y: 120, w: 342, h: 64 }),
      makeText('Должник наконец нажал «СКИНУ ПРЯМО СЕЙЧАС!». Скринь экран — теперь есть доказательство.', {
        x: 24,
        y: 210,
        w: 342,
        h: 132,
      }),
      makeText('Скопируй эту ловушку себе и замени сумму за 10 секунд на blokker.ru', {
        x: 24,
        y: 376,
        w: 342,
        h: 100,
      }),
      makeButton(
        'Повторить для друга',
        { x: 55, y: 520, w: 280, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: againBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: mainId }] }],
        { id: againBtnId },
      ),
    ],
  });

  const screenMain = createScreen('Долг', {
    id: mainId,
    kind: 'content',
    blocks: [
      makeText('ЛОВУШКА ДЛЯ ДОЛЖНИКА', { x: 24, y: 86, w: 342, h: 48 }),
      makeText('Вернёшь 5 000 ₽?', { x: 24, y: 162, w: 342, h: 80 }),
      makeButton(
        'СКИНУ ПРЯМО СЕЙЧАС!',
        { x: 35, y: 296, w: 320, h: 74 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: payBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenWin.id }] }],
        { id: payBtnId },
      ),
      makeButton(
        'Отдам на следующей неделе',
        { x: 35, y: 470, w: 320, h: 64 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: fleeBtnId } }, do: [{ kind: 'goTo', to: 'screen', screenId: screenWin.id }] }],
        {
          id: fleeBtnId,
          behaviors: [{ kind: 'flee', distance: 135, speed: 1.7, times: 6 }],
        },
      ),
    ],
  });

  return buildAssembly(
    'Ловушка для должника: Вернёшь 5 000 ₽?',
    'Отправь тому, кто должен денег — кнопка «Отдам на следующей неделе» сама убегает.',
    [],
    [screenMain, screenWin],
  );
}

function buildSozvon() {
  const costVar = createVariable('Шаурмы', 'number', 0);

  const q1Id = createId();
  const q1 = makeOptionBlocks(
    [
      { label: '2–3 человека (мини-синк)', score: 3 },
      { label: '4–6 человек (отдел)', score: 8 },
      { label: '7–10 человек (полный зум)', score: 15 },
      { label: '11+ человек (конференция боли)', score: 28 },
    ],
    0,
    70,
  );
  const s1 = createScreen('Участники', {
    kind: 'question',
    blocks: [
      makeText('«БЫСТРЫЙ СИНК НА 5 МИНУТ»', { x: 24, y: 74, w: 342, h: 48 }),
      makeText('Сколько человек сидело на созвоне с выключенными камерами?', { x: 24, y: 132, w: 342, h: 100 }),
      createBlock('singleChoice', {
        id: q1Id,
        name: 'Людей на созвоне',
        frame: { x: 32, y: 266, w: 326, h: 290 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q1.optionMeta },
        children: q1.children,
        rules: q1.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q1Id },
          if: { kind: 'answer', questionBlockId: q1Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: costVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const q2Id = createId();
  const q2 = makeOptionBlocks(
    [
      { label: '15 минут (редкость)', score: 5 },
      { label: '42 минуты (классика «5 минут»)', score: 24 },
      { label: '1 час («не расходимся»)', score: 42 },
      { label: '2 часа+ (уже пообедали в эфире)', score: 76 },
    ],
    0,
    70,
  );
  const s2 = createScreen('Длительность', {
    kind: 'question',
    blocks: [
      makeText('ШАГ 2 ИЗ 3 · ТАЙМИНГ', { x: 24, y: 74, w: 342, h: 44 }),
      makeText('Сколько на самом деле длился ваш «быстрый» синк?', { x: 24, y: 132, w: 342, h: 98 }),
      createBlock('singleChoice', {
        id: q2Id,
        name: 'Длительность созвона',
        frame: { x: 32, y: 266, w: 326, h: 290 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q2.optionMeta },
        children: q2.children,
        rules: q2.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q2Id },
          if: { kind: 'answer', questionBlockId: q2Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: costVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const q3Id = createId();
  const q3 = makeOptionBlocks(
    [
      { label: '«Ладно, решим в чате!»', score: 20 },
      { label: '«Назначим ещё один созвон»', score: 35 },
      { label: 'Решили 1 задачу (чудо!)', score: 0 },
    ],
    0,
    72,
  );
  const s3 = createScreen('Итог', {
    kind: 'question',
    blocks: [
      makeText('ШАГ 3 ИЗ 3 · РЕЗУЛЬТАТ', { x: 24, y: 74, w: 342, h: 44 }),
      makeText('Чем всё закончилось?', { x: 24, y: 136, w: 342, h: 72 }),
      createBlock('singleChoice', {
        id: q3Id,
        name: 'Итог созвона',
        frame: { x: 32, y: 256, w: 326, h: 230 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q3.optionMeta },
        children: q3.children,
        rules: q3.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q3Id },
          if: { kind: 'answer', questionBlockId: q3Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: costVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const res = createScreen('Счёт созвона', {
    kind: 'result',
    blocks: [
      makeText('СГОРЕЛО В ЭКВИВАЛЕНТЕ ШАУРМ:', { x: 24, y: 92, w: 342, h: 64 }),
      createBlock('value', {
        name: 'Шаурмы',
        frame: { x: 95, y: 174, w: 200, h: 100 },
        props: { variableId: costVar.id, format: 'number' },
      }),
      makeText('Примерно 300 ₽ за одну шаурму. Делай скрин и кидай в рабочий чат! (Эталон: 91 шаурма = 27 400 ₽.)', {
        x: 24,
        y: 300,
        w: 342,
        h: 120,
      }),
      makeText('Скопируй калькулятор под свой отдел бесплатно на blokker.ru', {
        x: 24,
        y: 448,
        w: 342,
        h: 92,
      }),
    ],
  });

  return buildAssembly(
    'Калькулятор созвона: сколько шаурм сгорело',
    'Посчитай, во сколько обошёлся «быстрый синк на 5 минут», и скинь скрин коллегам.',
    [costVar],
    [s1, s2, s3, res],
  );
}

function buildGlaz() {
  const scoreVar = createVariable('Зоркость', 'number', 0);

  const r1IntroBtn = createId();
  const s1Show = createScreen('Комната 1', {
    kind: 'content',
    blocks: [
      makeText('ЛОВУШКА 1 ИЗ 3 · ЗАПОМНИ!', { x: 24, y: 76, w: 342, h: 48 }),
      makeText('В комнате: синее окно, зелёная кружка, рыжий кот на полке и жёлтая лампа справа сверху.', {
        x: 24,
        y: 162,
        w: 342,
        h: 150,
      }),
      makeText('Через секунду нажми «Дальше» — не возвращайся!', { x: 24, y: 344, w: 342, h: 80 }),
      makeButton(
        'Запомнил, дальше →',
        { x: 45, y: 468, w: 300, h: 66 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: r1IntroBtn } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: r1IntroBtn },
      ),
    ],
  });

  const traps = [
    {
      title: 'ЧТО ИСЧЕЗЛО В КОМНАТЕ?',
      prompt: '87% не замечают самую очевидную деталь.',
      opts: [
        { label: 'Рыжий кот', correct: false, score: 0 },
        { label: 'Жёлтая лампа сверху', correct: true, score: 1 },
        { label: 'Зелёная кружка', correct: false, score: 0 },
      ],
    },
    {
      title: 'ЛОВУШКА 2 ИЗ 3 · СКОЛЬКО «О»?',
      prompt: 'Посчитай букву «О» за 2 секунды: МОЛОКО С КОКОСОМ',
      opts: [
        { label: '5 букв «О»', correct: false, score: 0 },
        { label: '6 букв «О»', correct: true, score: 1 },
        { label: '4 буквы «О»', correct: false, score: 0 },
      ],
    },
    {
      title: 'ЛОВУШКА 3 ИЗ 3 · ЛИШНЯЯ ЦИФРА',
      prompt: 'Что здесь написано НЕ так: 1 2 3 4 5 5 6 7 8 9 ?',
      opts: [
        { label: 'Пропущена 6', correct: false, score: 0 },
        { label: 'Цифра 5 повторяется дважды', correct: true, score: 1 },
        { label: 'Всё верно', correct: false, score: 0 },
      ],
    },
  ];

  const trapScreens = traps.map((t, idx) => {
    const qId = createId();
    const { optionMeta, children } = makeOptionBlocks(t.opts, 0, 74, 326, 60);
    const rightOpt = optionMeta.find((o) => o.correct);
    return createScreen(`Ловушка ${idx + 1}`, {
      kind: 'question',
      blocks: [
        makeText(t.title, { x: 24, y: 74, w: 342, h: 52 }),
        makeText(t.prompt, { x: 24, y: 140, w: 342, h: 108 }),
        createBlock('singleChoice', {
          id: qId,
          name: `Ответ ${idx + 1}`,
          frame: { x: 32, y: 286, w: 326, h: 240 },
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

  const res = createScreen('Результат', {
    kind: 'result',
    blocks: [
      makeText('ТВОЙ СЧЁТ ЗОРКОСТИ (из 3)', { x: 24, y: 102, w: 342, h: 56 }),
      createBlock('value', {
        name: 'Счёт',
        frame: { x: 95, y: 180, w: 200, h: 100 },
        props: { variableId: scoreVar.id, format: 'number' },
      }),
      makeText('3/3 — глаз-алмаз! 2/3 — внимательнее среднего. 0–1 — мозг дорисовал сам.', {
        x: 24,
        y: 306,
        w: 342,
        h: 112,
      }),
      makeText('Скопируй тест себе и проверь друзей на blokker.ru', {
        x: 24,
        y: 446,
        w: 342,
        h: 88,
      }),
    ],
  });

  return buildAssembly(
    'Проверь глаза за 20 сек: 3 ловушки',
    'Три жёсткие ловушки внимания — узнай свой счёт без регистрации.',
    [scoreVar],
    [s1Show, ...trapScreens, res],
  );
}

function buildTochka() {
  const indexVar = createVariable('Душнила', 'number', 0);

  const q1Id = createId();
  const q1 = makeOptionBlocks(
    [
      { label: 'Пишу «Ок.» обязательно с точкой', score: 3 },
      { label: '«ок» — без точки и без зла', score: 0 },
      { label: 'Ставлю скобочку))) чтобы не обиделись', score: 1 },
    ],
    0,
    74,
  );
  const s1 = createScreen('Точка', {
    kind: 'question',
    blocks: [
      makeText('ПРИВЫЧКА #1 · ТОЧКА В КОНЦЕ', { x: 24, y: 74, w: 342, h: 48 }),
      makeText('Как ты отвечаешь на просьбу в переписке?', { x: 24, y: 138, w: 342, h: 86 }),
      createBlock('singleChoice', {
        id: q1Id,
        name: 'Точка в конце',
        frame: { x: 32, y: 266, w: 326, h: 240 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q1.optionMeta },
        children: q1.children,
        rules: q1.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q1Id },
          if: { kind: 'answer', questionBlockId: q1Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: indexVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const q2Id = createId();
  const q2 = makeOptionBlocks(
    [
      { label: 'Записываю голосовое на 04:38', score: 4 },
      { label: 'Шлю 7 коротких сообщений по слову', score: 2 },
      { label: 'Пишу всё одним понятным текстом', score: 0 },
    ],
    0,
    74,
  );
  const s2 = createScreen('Голосовые', {
    kind: 'question',
    blocks: [
      makeText('ПРИВЫЧКА #2 · ГОЛОСОВОЕ', { x: 24, y: 74, w: 342, h: 48 }),
      makeText('Как ты объясняешь простую мысль на две строки?', { x: 24, y: 138, w: 342, h: 86 }),
      createBlock('singleChoice', {
        id: q2Id,
        name: 'Голосовые',
        frame: { x: 32, y: 266, w: 326, h: 240 },
        props: { required: true, shuffle: false, autoAdvance: true, options: q2.optionMeta },
        children: q2.children,
        rules: q2.optionMeta.map((o) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: q2Id },
          if: { kind: 'answer', questionBlockId: q2Id, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: indexVar.id, op: 'add', value: o.score }],
        })),
      }),
    ],
  });

  const swId = createId();
  const s3BtnId = createId();
  const s3 = createScreen('Надо поговорить', {
    kind: 'question',
    blocks: [
      makeText('ПРИВЫЧКА #3 · СООБЩЕНИЕ', { x: 24, y: 74, w: 342, h: 48 }),
      makeText('Пишешь «Надо поговорить» и уходишь из сети на 2 часа?', { x: 24, y: 136, w: 342, h: 96 }),
      createBlock('swipe', {
        id: swId,
        name: 'Надо поговорить',
        frame: { x: 32, y: 274, w: 326, h: 180 },
        props: { leftLabel: 'Нет, пишу суть', rightLabel: 'Было дело', buttons: true, required: true },
        rules: [
          {
            id: createId(),
            when: { kind: 'swipe', direction: 'right', on: { kind: 'block', blockId: swId } },
            do: [{ kind: 'setVariable', variableId: indexVar.id, op: 'add', value: 3 }],
          },
        ],
      }),
      makeButton(
        'Узнать мой индекс',
        { x: 55, y: 496, w: 280, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: s3BtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: s3BtnId },
      ),
    ],
  });

  const res = createScreen('Вердикт', {
    kind: 'result',
    blocks: [
      makeText('ИНДЕКС ДУШНИЛЫ (из 10)', { x: 24, y: 96, w: 342, h: 54 }),
      createBlock('value', {
        name: 'Балл',
        frame: { x: 95, y: 170, w: 200, h: 100 },
        props: { variableId: indexVar.id, format: 'number' },
      }),
      makeText('0–2: Комфортный человек · 3–6: Лёгкий перфекционист · 7–10: Гроза чатов (перешли другу с голосовыми!).', {
        x: 24,
        y: 300,
        w: 342,
        h: 120,
      }),
      makeText('Скопируй тест себе и проверь свой чат на blokker.ru', {
        x: 24,
        y: 448,
        w: 342,
        h: 88,
      }),
    ],
  });

  return buildAssembly(
    'Индекс душнилы в чатах',
    'Проверь себя и друга на «Ок.», голосовые на 04:38 и «Надо поговорить».',
    [indexVar],
    [s1, s2, s3, res],
  );
}

function buildVybor() {
  const freeVar = createVariable('Свобода', 'number', 0);

  const dilemmas = [
    {
      title: 'ДИЛЕММА 1 ИЗ 3',
      prompt: 'Деньги или свобода?',
      opts: [
        { label: '300 000 ₽/мес вообще без выходных', score: 0 },
        { label: '120 000 ₽/мес и 4 часа работы в день', score: 1 },
      ],
    },
    {
      title: 'ДИЛЕММА 2 ИЗ 3',
      prompt: 'Сразу или стабильно?',
      opts: [
        { label: '1 000 000 ₽ прямо сейчас', score: 0 },
        { label: '10 000 ₽ каждую неделю всю жизнь', score: 1 },
      ],
    },
    {
      title: 'ДИЛЕММА 3 · СЕКРЕТНАЯ',
      prompt: 'Ты нашёл способ работать 2 дня в неделю при прежнем доходе. Расскажешь шефу?',
      opts: [
        { label: 'Да, попрошу повышение и больше задач', score: 0 },
        { label: 'Нет, спокойно живу свою жизнь', score: 1 },
      ],
    },
  ];

  const screens = dilemmas.map((d, idx) => {
    const qId = createId();
    const { optionMeta, children } = makeOptionBlocks(d.opts, 0, 92, 326, 76);
    return createScreen(`Дилемма ${idx + 1}`, {
      kind: 'question',
      blocks: [
        makeText(d.title, { x: 24, y: 80, w: 342, h: 48 }),
        makeText(d.prompt, { x: 24, y: 146, w: 342, h: 112 }),
        createBlock('singleChoice', {
          id: qId,
          name: d.title,
          frame: { x: 32, y: 300, w: 326, h: 200 },
          props: { required: true, shuffle: false, autoAdvance: true, options: optionMeta },
          children,
          rules: optionMeta.map((o) => ({
            id: createId(),
            when: { kind: 'answer', questionBlockId: qId },
            if: { kind: 'answer', questionBlockId: qId, op: 'selected', value: o.id },
            do: [{ kind: 'setVariable', variableId: freeVar.id, op: 'add', value: o.score }],
          })),
        }),
      ],
    });
  });

  const res = createScreen('Архетип', {
    kind: 'result',
    blocks: [
      makeText('ОЧКОВ «СВОБОДЫ» (из 3)', { x: 24, y: 98, w: 342, h: 56 }),
      createBlock('value', {
        name: 'Свобода',
        frame: { x: 95, y: 176, w: 200, h: 100 },
        props: { variableId: freeVar.id, format: 'number' },
      }),
      makeText('0: «Амбициозный акула» · 1–2: «Холодный стратег» · 3: «Свободный архитектор времени» (68% выбирают свободу!).', {
        x: 24,
        y: 304,
        w: 342,
        h: 124,
      }),
      makeText('Скопируй дилеммы и собери свой опрос на blokker.ru', {
        x: 24,
        y: 454,
        w: 342,
        h: 84,
      }),
    ],
  });

  return buildAssembly(
    'Деньги или свобода? 3 дилеммы',
    'Три жёстких выбора: узнай свой архетип и сравни с друзьями.',
    [freeVar],
    [...screens, res],
  );
}

function buildEda() {
  const matchVar = createVariable('Ужин', 'text', 'Том-ям');
  const dishes = [
    { name: 'Пицца Пепперони', note: '«Тяжело, но вдруг?»' },
    { name: 'Сет суши и роллов', note: '«Вчера ели, но классика!»' },
    { name: 'Сочный бургер и картошка', note: '«Пятница же!»' },
    { name: 'Том-ям с креветками', note: '«Остро и горячо»' },
  ];

  const screens = dishes.map((dish, idx) => {
    const swId = createId();
    const btnId = createId();
    return createScreen(dish.name, {
      kind: 'question',
      blocks: [
        makeText(`ВАРИАНТ ${idx + 1} ИЗ ${dishes.length}`, { x: 24, y: 74, w: 342, h: 42 }),
        makeText(`${dish.name}\n${dish.note}`, { x: 24, y: 134, w: 342, h: 102 }),
        createBlock('swipe', {
          id: swId,
          name: dish.name,
          frame: { x: 32, y: 274, w: 326, h: 186 },
          props: { leftLabel: 'Не хочу', rightLabel: 'Берём!', buttons: true, required: true },
          rules: [
            {
              id: createId(),
              when: { kind: 'swipe', direction: 'right', on: { kind: 'block', blockId: swId } },
              do: [{ kind: 'setVariable', variableId: matchVar.id, op: 'set', value: dish.name }],
            },
          ],
        }),
        makeButton(
          idx === dishes.length - 1 ? 'Показать мэтч!' : 'Следующее блюдо →',
          { x: 45, y: 500, w: 300, h: 64 },
          [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: btnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
          { id: btnId },
        ),
      ],
    });
  });

  const res = createScreen('Мэтч на ужин', {
    kind: 'result',
    blocks: [
      makeText('МЭТЧ НА СЕГОДНЯ:', { x: 24, y: 106, w: 342, h: 52 }),
      createBlock('value', {
        name: 'Блюдо',
        frame: { x: 24, y: 186, w: 342, h: 120 },
        props: { variableId: matchVar.id, format: 'text' },
      }),
      makeText('Ужин выбран за 15 секунд — без 40 минут споров и «мне всё равно»!', {
        x: 24,
        y: 332,
        w: 342,
        h: 100,
      }),
      makeText('Скопируй свайпер и впиши свои любимые кафе на blokker.ru', {
        x: 24,
        y: 458,
        w: 342,
        h: 88,
      }),
    ],
  });

  return buildAssembly(
    'Свайпер еды для двоих',
    'Выбери ужин за 15 секунд без скандала «мне всё равно».',
    [matchVar],
    [...screens, res],
  );
}

function buildZadacha() {
  const scoreVar = createVariable('Верно', 'number', 0);

  const tasks = [
    {
      title: 'ЛОВУШКА 1 ИЗ 3 · СКИДКА',
      prompt: 'Куртка стоит 10 000 ₽. Дали скидку −50%, а потом ещё −50%. Сколько платить?',
      opts: [
        { label: '0 ₽ (бесплатно!)', correct: false, score: 0 },
        { label: '2 500 ₽ (10 000 → 5 000 → 2 500)', correct: true, score: 1 },
        { label: '5 000 ₽', correct: false, score: 0 },
      ],
    },
    {
      title: 'ЛОВУШКА 2 ИЗ 3 · ПИЦЦА',
      prompt: 'Где больше пиццы за те же деньги: две по 30 см или одна на 45 см?',
      opts: [
        { label: 'В двух по 30 см', correct: false, score: 0 },
        { label: 'В одной на 45 см (площадь больше!)', correct: true, score: 1 },
        { label: 'Одинаково', correct: false, score: 0 },
      ],
    },
    {
      title: 'ЛОВУШКА 3 ИЗ 3 · ЧЕК',
      prompt: 'Куртка и шапка вместе стоят 11 000 ₽. Куртка дороже шапки на 10 000 ₽. Сколько стоит шапка?',
      opts: [
        { label: '1 000 ₽', correct: false, score: 0 },
        { label: '500 ₽ (10 500 + 500 = 11 000)', correct: true, score: 1 },
        { label: '1 500 ₽', correct: false, score: 0 },
      ],
    },
  ];

  const screens = tasks.map((t, idx) => {
    const qId = createId();
    const { optionMeta, children } = makeOptionBlocks(t.opts, 0, 74, 326, 60);
    const rightOpt = optionMeta.find((o) => o.correct);
    return createScreen(`Задача ${idx + 1}`, {
      kind: 'question',
      blocks: [
        makeText(t.title, { x: 24, y: 74, w: 342, h: 48 }),
        makeText(t.prompt, { x: 24, y: 136, w: 342, h: 118 }),
        createBlock('singleChoice', {
          id: qId,
          name: t.title,
          frame: { x: 32, y: 288, w: 326, h: 240 },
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

  const res = createScreen('Итог', {
    kind: 'result',
    blocks: [
      makeText('РЕШЕНО ВЕРНО (из 3)', { x: 24, y: 100, w: 342, h: 56 }),
      createBlock('value', {
        name: 'Счёт',
        frame: { x: 95, y: 178, w: 200, h: 100 },
        props: { variableId: scoreVar.id, format: 'number' },
      }),
      makeText('94% спотыкаются хотя бы на одной. Скинь другу и проверь! (1: 2 500 ₽ · 2: 45 см · 3: 500 ₽)', {
        x: 24,
        y: 304,
        w: 342,
        h: 120,
      }),
      makeText('Скопируй квиз себе бесплатно на blokker.ru', {
        x: 24,
        y: 452,
        w: 342,
        h: 82,
      }),
    ],
  });

  return buildAssembly(
    '3 ловушки из магазинов: −50% и −50%',
    'Проверь, не обманывают ли тебя акции, пицца и ценники.',
    [scoreVar],
    [...screens, res],
  );
}

function buildOtmazka() {
  const excuseVar = createVariable('Отмазка', 'text', '«Забираю посылку для офиса, скоро буду!»');
  const wheelId = createId();
  const s1Id = createId();
  const s2Id = createId();
  const s3Id = createId();
  const s4Id = createId();

  const sectorBlocks = [
    createBlock('shape', {
      id: s1Id,
      name: 'Дипломат',
      frame: { x: 0, y: 0, w: 120, h: 120 },
      textLayer: textOf('Дипломат'),
    }),
    createBlock('shape', {
      id: s2Id,
      name: 'Технарь',
      frame: { x: 126, y: 0, w: 120, h: 120 },
      textLayer: textOf('Технарь'),
    }),
    createBlock('shape', {
      id: s3Id,
      name: 'Хардкор',
      frame: { x: 0, y: 126, w: 120, h: 120 },
      textLayer: textOf('Хардкор'),
    }),
    createBlock('shape', {
      id: s4Id,
      name: 'Честность',
      frame: { x: 126, y: 126, w: 120, h: 120 },
      textLayer: textOf('Честность'),
    }),
  ];

  const pickBtnId = createId();
  const sWheel = createScreen('Рулетка', {
    kind: 'content',
    blocks: [
      makeText('ПРОСПАЛ НА 40 МИНУТ?', { x: 24, y: 66, w: 342, h: 48 }),
      makeText('Покрути рулетку отмазок для шефа (3 уровня риска):', { x: 24, y: 122, w: 342, h: 66 }),
      createBlock('container', {
        id: wheelId,
        name: 'Колесо отмазок',
        frame: { x: 72, y: 204, w: 246, h: 246 },
        children: sectorBlocks,
        behaviors: [
          {
            kind: 'wheel',
            sectors: [
              { blockId: s1Id, weight: 1 },
              { blockId: s2Id, weight: 1 },
              { blockId: s3Id, weight: 1 },
              { blockId: s4Id, weight: 1 },
            ],
            spinMs: 3000,
          },
        ],
      }),
      makeButton(
        'Выбрать уровень риска →',
        { x: 45, y: 482, w: 300, h: 64 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: pickBtnId } }, do: [{ kind: 'goTo', to: 'next' }] }],
        { id: pickBtnId },
      ),
    ],
  });

  const qId = createId();
  const levels = makeOptionBlocks(
    [
      { label: 'Дипломат (безопасно)', tags: ['diplomat'] },
      { label: 'Технарь (обновление ОС)', tags: ['tech'] },
      { label: 'Хардкор (рискнуть!)', tags: ['hard'] },
      { label: 'Честно (неожиданно)', tags: ['honest'] },
    ],
    0,
    70,
  );
  const excuseByIdx = [
    '«Забираю посылку для офиса, скоро буду!»',
    '«Ноутбук ушёл в обновление перед выходом — 98% уже час!»',
    '«Приснилось, что я уже поработал, буду завтра!»',
    '«Будильник не предал — предал я. Уже бегу с кофе!»',
  ];

  const sPick = createScreen('Уровень риска', {
    kind: 'question',
    blocks: [
      makeText('ВЫБЕРИ УРОВЕНЬ ОТМАЗКИ', { x: 24, y: 76, w: 342, h: 52 }),
      makeText('Нажми вариант — получишь готовое сообщение для шефа:', { x: 24, y: 138, w: 342, h: 86 }),
      createBlock('singleChoice', {
        id: qId,
        name: 'Уровень отмазки',
        frame: { x: 32, y: 266, w: 326, h: 290 },
        props: { required: true, shuffle: false, autoAdvance: true, options: levels.optionMeta },
        children: levels.children,
        rules: levels.optionMeta.map((o, i) => ({
          id: createId(),
          when: { kind: 'answer', questionBlockId: qId },
          if: { kind: 'answer', questionBlockId: qId, op: 'selected', value: o.id },
          do: [{ kind: 'setVariable', variableId: excuseVar.id, op: 'set', value: excuseByIdx[i] }],
        })),
      }),
    ],
  });

  const replayId = createId();
  const res = createScreen('Готовая отмазка', {
    kind: 'result',
    blocks: [
      makeText('ТВОЯ ОТМАЗКА НА ПОНЕДЕЛЬНИК:', { x: 24, y: 94, w: 342, h: 64 }),
      createBlock('value', {
        name: 'Текст отмазки',
        frame: { x: 24, y: 184, w: 342, h: 170 },
        props: { variableId: excuseVar.id, format: 'text' },
      }),
      makeText('Скопируй сборку на blokker.ru и добавь свои коронные отмазки!', {
        x: 24,
        y: 382,
        w: 342,
        h: 92,
      }),
      makeButton(
        'Крутить ещё раз',
        { x: 55, y: 506, w: 280, h: 62 },
        [{ id: createId(), when: { kind: 'tap', source: { kind: 'block', blockId: replayId } }, do: [{ kind: 'goTo', to: 'screen', screenId: sWheel.id }] }],
        { id: replayId },
      ),
    ],
  });

  return buildAssembly(
    'Рулетка отмазок для шефа',
    'Проспал на 40 минут? Покрути колесо удачи и выбери уровень риска.',
    [excuseVar],
    [sWheel, sPick, res],
  );
}

const items = [
  { slug: 'mozg', reelId: 'reel01', doc: buildMozg(), category: 'Игры и тесты' },
  {
    slug: 'knopka',
    reelId: 'reel02',
    extraAccessPoints: ['qr-reel14', 'ig-reel14', 'yt-reel14'],
    doc: buildKnopka(),
    category: 'Юмор и приколы',
  },
  { slug: 'detektor', reelId: 'reel03', doc: buildDetektor(), category: 'Психология' },
  { slug: 'schet', reelId: 'reel04', doc: buildSchet(), category: 'Для чата друзей' },
  { slug: 'sekunda', reelId: 'reel05', doc: buildSekunda(), category: 'Игры и тесты' },
  { slug: 'dolg', reelId: 'reel06', doc: buildDolg(), category: 'Юмор и приколы' },
  { slug: 'sozvon', reelId: 'reel07', doc: buildSozvon(), category: 'Работа и офис' },
  { slug: 'glaz', reelId: 'reel08', doc: buildGlaz(), category: 'Игры и тесты' },
  { slug: 'tochka', reelId: 'reel09', doc: buildTochka(), category: 'Для чата друзей' },
  { slug: 'vybor', reelId: 'reel10', doc: buildVybor(), category: 'Психология' },
  { slug: 'eda', reelId: 'reel11', doc: buildEda(), category: 'Игры и тесты' },
  { slug: 'zadacha', reelId: 'reel12', doc: buildZadacha(), category: 'Квизы и задачи' },
  { slug: 'otmazka', reelId: 'reel13', doc: buildOtmazka(), category: 'Юмор и приколы' },
];

const payloads = [];
for (const item of items) {
  const path = join(OUT_DIR, `${item.slug}.json`);
  writeFileSync(path, JSON.stringify(item.doc, null, 2), 'utf8');
  const accessPoints = [`qr-${item.reelId}`, `ig-${item.reelId}`, `yt-${item.reelId}`, ...(item.extraAccessPoints ?? [])];
  payloads.push({
    slug: item.slug,
    reelId: item.reelId,
    name: item.doc.meta.title,
    category: item.category,
    accessPoints,
    targetQrUrl: `https://blokker.ru/s/${item.slug}?p=qr-${item.reelId}`,
    screensCount: item.doc.screens.length,
    blocksCount: item.doc.screens.reduce((acc, s) => acc + s.blocks.length, 0),
    documentFile: `assemblies/${item.slug}.json`,
  });
  console.log(`OK ${item.slug}.json (${item.doc.screens.length} экранов, точек: ${accessPoints.length}, ПД: 0)`);
}

writeFileSync(join(OUT_DIR, 'publish-payloads.json'), JSON.stringify(payloads, null, 2), 'utf8');
console.log(`OK publish-payloads.json (${payloads.length} сборок)`);
