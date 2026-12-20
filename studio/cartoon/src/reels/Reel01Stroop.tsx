import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {FilmOverlay} from '../shared/backgrounds/Room';
import {BlokkerIcon, Cam, Pop, Sfx, Svg} from '../shared/episodes/kit';
import {
	ACCENT,
	BlokkerMiniFooter,
	CREAM,
	FONT_STACK,
	H,
	INK,
	QrMagnetCard,
	ReelAudioTrack,
	ReelSubtitles,
	ReelTiming,
	RetentionBar,
	ScreenDiveOverlay,
	SfxCue,
	TapFinger,
	TopHookPill,
	W,
	YELLOW,
} from './ReelKit';
import timingJson from './timing/reel01-timing.json';

const TIMING = timingJson as ReelTiming;
export const REEL01_DURATION = TIMING.durationInFrames;

const segStart = (idx: number, fallback: number) => TIMING.segments[idx]?.from ?? fallback;

type StroopCard = {
	word: string;
	inkColor: string;
	colorName: string;
	isTrap?: boolean;
};

const CARDS: StroopCard[] = [
	{word: 'СИНИЙ', inkColor: '#D93829', colorName: 'КРАСНЫЙ'},
	{word: 'ЗЕЛЁНЫЙ', inkColor: '#F2B705', colorName: 'ЖЁЛТЫЙ'},
	{word: 'СИНИЙ', inkColor: '#2E9B5F', colorName: 'ЗЕЛЁНЫЙ', isTrap: true},
];

const StroopBackground: React.FC<{dark?: boolean}> = ({dark = false}) => (
	<>
		<rect width={W} height={H} fill={dark ? '#141311' : CREAM} />
		{Array.from({length: 12}).map((_, i) => (
			<line
				key={i}
				x1={i * 100}
				y1={0}
				x2={i * 100}
				y2={H}
				stroke={dark ? 'rgba(255,255,255,0.05)' : 'rgba(29,27,24,0.05)'}
				strokeWidth={2}
			/>
		))}
		{Array.from({length: 20}).map((_, i) => (
			<line
				key={i}
				x1={0}
				y1={i * 100}
				x2={W}
				y2={i * 100}
				stroke={dark ? 'rgba(255,255,255,0.05)' : 'rgba(29,27,24,0.05)'}
				strokeWidth={2}
			/>
		))}
		<circle cx={140} cy={360} r={220} fill={ACCENT} opacity={dark ? 0.16 : 0.08} />
		<circle cx={940} cy={1380} r={260} fill={YELLOW} opacity={dark ? 0.14 : 0.12} />
	</>
);

const MockMozgPhone: React.FC<{local: number}> = ({local}) => {
	const tapped1 = local > 42;
	const tapped2 = local > 96;
	const round = tapped2 ? 5 : tapped1 ? 4 : 3;
	const score = tapped2 ? 4 : tapped1 ? 3 : 2;
	const fingerX = tapped2 ? 495 : tapped1 ? 495 : interpolate(local, [12, 40], [660, 495], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const fingerY = tapped2 ? 930 : tapped1 ? 1020 : interpolate(local, [12, 40], [1120, 930], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const tapping = (local >= 40 && local <= 46) || (local >= 94 && local <= 100);

	return (
		<g>
			<rect x={166} y={336} width={676} height={956} rx={58} fill="#141311" stroke={INK} strokeWidth={10} />
			<rect x={190} y={360} width={628} height={908} rx={44} fill={CREAM} />
			<rect x={414} y={378} width={180} height={30} rx={15} fill="#141311" />

			{/* Верхняя панель плеера Блоккера */}
			<BlokkerIcon x={228} y={432} size={46} />
			<text x={288} y={465} fontFamily={FONT_STACK} fontWeight={900} fontSize={30} fill={INK}>
				blokker.ru/s/mozg
			</text>
			<rect x={652} y={432} width={128} height={44} rx={22} fill={YELLOW} stroke={INK} strokeWidth={3} />
			<text x={716} y={463} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={24} fill={INK}>
				{score}/5
			</text>

			{/* Прогресс */}
			<rect x={228} y={504} width={552} height={16} rx={8} fill="#E5DFD5" />
			<rect x={228} y={504} width={(552 * round) / 5} height={16} rx={8} fill={ACCENT} />
			<text x={504} y={562} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={26} fill="#6B665D">
				Раунд {round} из 5 · Жми ЦВЕТ букв
			</text>

			{/* Карточка слова */}
			<rect x={228} y={596} width={552} height={212} rx={32} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<text
				x={504}
				y={728}
				textAnchor="middle"
				fontFamily={FONT_STACK}
				fontWeight={900}
				fontSize={92}
				fill={round === 3 ? '#2F5DA8' : round === 4 ? '#2E9B5F' : '#E4572E'}
			>
				{round === 3 ? 'КРАСНЫЙ' : round === 4 ? 'ЖЁЛТЫЙ' : 'ЧЁРНЫЙ'}
			</text>

			{/* Кнопки ответа */}
			{(round === 3 ? ['Красный', 'Синий', 'Оранжевый'] : round === 4 ? ['Зелёный', 'Жёлтый', 'Фиолетовый'] : ['Оранжевый', 'Чёрный', 'Белый']).map(
				(label, idx) => {
					const by = 856 + idx * 108;
					const chosen = (round === 3 && idx === 1 && local > 34) || (round === 4 && idx === 0 && local > 88);
					return (
						<g key={label}>
							<rect
								x={228}
								y={by}
								width={552}
								height={86}
								rx={24}
								fill={chosen ? '#2E9B5F' : '#FFFFFF'}
								stroke={INK}
								strokeWidth={5}
							/>
							<text
								x={504}
								y={by + 54}
								textAnchor="middle"
								fontFamily={FONT_STACK}
								fontWeight={900}
								fontSize={36}
								fill={chosen ? '#FFFFFF' : INK}
							>
								{label}
							</text>
						</g>
					);
				},
			)}
			<TapFinger x={fingerX} y={fingerY} tapping={tapping} />
		</g>
	);
};

const StroopContent: React.FC<{staticFrame?: number}> = () => {
	const f = useCurrentFrame();
	const {fps} = useVideoConfig();

	const s1 = segStart(0, 0);
	const s2 = segStart(1, 90);
	const s3 = segStart(2, 185);
	const s4 = segStart(3, 330);
	const s5 = segStart(4, 430);
	const s6 = segStart(5, 560);
	const s7 = segStart(6, 700);

	const showPhone = f >= s5 && f < s6;
	const showQr = f >= s6 && f < s7 + 12;
	const isTrapBeat = f >= s3 && f < s4;
	const activeCardIdx = f < s2 ? 0 : f < s2 + 52 ? 0 : f < s3 ? 1 : 2;
	const card = CARDS[activeCardIdx];
	const cardLocal = activeCardIdx === 0 ? f : activeCardIdx === 1 ? f - (s2 + 52) : f - s3;
	const cardScale = spring({frame: Math.max(0, cardLocal), fps, config: {damping: 12, stiffness: 200}, from: 0.72});
	const shakeX = isTrapBeat && f > s3 + 32 && f < s3 + 58 ? Math.sin(f * 2.2) * 18 : 0;

	// Круговой таймер
	const timerPct = activeCardIdx === 2 ? interpolate(f, [s3, s3 + 36], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : interpolate(cardLocal, [0, 48], [1, 0.15], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const ringC = 2 * Math.PI * 56;

	const sfxCues: SfxCue[] = [
		{at: s1 + 2, file: 'pop.wav'},
		{at: s2, file: 'tick.wav'},
		{at: s2 + 26, file: 'tick.wav'},
		{at: s2 + 52, file: 'pop.wav'},
		{at: s3, file: 'whoosh.wav'},
		{at: s3 + 34, file: 'buzz.wav', volume: 0.48},
		{at: s4, file: 'pop.wav'},
		{at: s5 - 4, file: 'whoosh.wav', volume: 0.52},
		{at: s5 + 42, file: 'ding.wav', volume: 0.4},
		{at: s5 + 96, file: 'ding.wav', volume: 0.4},
		{at: s6, file: 'pop.wav', volume: 0.45},
	];

	const push = showQr ? 1 : interpolate(f, [0, REEL01_DURATION], [1.0, 1.07]);

	return (
		<AbsoluteFill style={{backgroundColor: CREAM}}>
			<ReelAudioTrack timing={TIMING} beatFile="beat-tech.wav" sfxCues={sfxCues} punchlineStart={s7} />
			<Svg bg={isTrapBeat ? '#141311' : CREAM}>
				<Cam s={push} cx={504} cy={880}>
					<StroopBackground dark={isTrapBeat} />

					{/* Фаза 1–3: Живые карточки эффекта Струпа */}
					{!showPhone && !showQr && f < s4 && (
						<g transform={`translate(${shakeX} 0)`}>
							<TopHookPill
								label="НАЗОВИ ЦВЕТ БУКВ!"
								sub="не читай слово · у тебя 1 секунда"
								accentBg={!isTrapBeat}
							/>

							{/* Счётчик карточек */}
							<g transform="translate(504 495)">
								<circle cx={0} cy={0} r={56} fill={isTrapBeat ? '#24211E' : '#FFFFFF'} stroke={INK} strokeWidth={8} />
								<circle
									cx={0}
									cy={0}
									r={56}
									fill="none"
									stroke={isTrapBeat ? ACCENT : YELLOW}
									strokeWidth={12}
									strokeDasharray={ringC}
									strokeDashoffset={ringC * (1 - timerPct)}
									transform="rotate(-90)"
								/>
								<text
									x={0}
									y={18}
									textAnchor="middle"
									fontFamily={FONT_STACK}
									fontWeight={900}
									fontSize={44}
									fill={isTrapBeat ? '#FFFFFF' : INK}
								>
									{activeCardIdx + 1}/3
								</text>
							</g>

							{/* Главная карточка со словом */}
							<g transform={`translate(504 820) scale(${cardScale}) translate(-504 -820)`}>
								<rect
									x={116}
									y={612}
									width={776}
									height={420}
									rx={48}
									fill="#FFFFFF"
									stroke={isTrapBeat ? ACCENT : INK}
									strokeWidth={12}
									style={{filter: 'drop-shadow(0 20px 0 rgba(29,27,24,0.22))'}}
								/>
								<text
									x={504}
									y={868}
									textAnchor="middle"
									fontFamily={FONT_STACK}
									fontWeight={900}
									fontSize={138}
									letterSpacing="-3"
									fill={card.inkColor}
								>
									{card.word.toUpperCase()}
								</text>
								{f > s3 + 32 && activeCardIdx === 2 && (
									<Pop at={s3 + 32} x={504} y={962}>
										<rect x={224} y={918} width={560} height={74} rx={37} fill={ACCENT} stroke={INK} strokeWidth={5} />
										<text x={504} y={968} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill="#FFFFFF">
											92% ОШИБАЮТСЯ ЗДЕСЬ!
										</text>
									</Pop>
								)}
							</g>

							{/* Подсказка под карточкой */}
							<rect x={164} y={1094} width={680} height={96} rx={32} fill={isTrapBeat ? '#24211E' : YELLOW} stroke={INK} strokeWidth={6} />
							<text
								x={504}
								y={1156}
								textAnchor="middle"
								fontFamily={FONT_STACK}
								fontWeight={900}
								fontSize={38}
								fill={isTrapBeat ? YELLOW : INK}
							>
								{f > s3 + 32 ? `Ответ: ${card.colorName}` : 'Быстро назови вслух!'}
							</text>
							<Sfx text="БАМ!" x={780} y={615} at={s3 + 34} dur={24} size={68} rot={10} />
						</g>
					)}

					{/* Фаза 4: Объяснение эффекта Струпа */}
					{f >= s4 && !showPhone && !showQr && (
						<g>
							<TopHookPill label="ЭФФЕКТ СТРУПА" sub="почему мозг спотыкается" accentBg={false} />
							<rect x={116} y={480} width={776} height={240} rx={40} fill="#FFFFFF" stroke={INK} strokeWidth={8} />
							<text x={164} y={554} fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={INK}>
								1. Мозг читает слово
							</text>
							<rect x={164} y={584} width={interpolate(f, [s4, s4 + 28], [80, 660], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})} height={46} rx={16} fill={ACCENT} />
							<text x={164} y={682} fontFamily={FONT_STACK} fontWeight={800} fontSize={30} fill="#6B665D">
								≈ 180 мс (автопилот)
							</text>

							<rect x={116} y={760} width={776} height={240} rx={40} fill="#FFFFFF" stroke={INK} strokeWidth={8} />
							<text x={164} y={834} fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={INK}>
								2. Распознаёт цвет букв
							</text>
							<rect x={164} y={864} width={interpolate(f, [s4 + 10, s4 + 42], [80, 390], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})} height={46} rx={16} fill={YELLOW} stroke={INK} strokeWidth={4} />
							<text x={164} y={962} fontFamily={FONT_STACK} fontWeight={800} fontSize={30} fill="#6B665D">
								≈ 340 мс (тормозит привычку)
							</text>

							<rect x={164} y={1054} width={680} height={110} rx={32} fill={ACCENT} stroke={INK} strokeWidth={6} />
							<text x={504} y={1122} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={40} fill="#FFFFFF">
								Полный тест — на 5 раундов →
							</text>
						</g>
					)}

					{/* Фаза 5: Нырок в экран реальной сборки Блоккера */}
					{showPhone && (
						<g>
							<TopHookPill label="ЖИВАЯ СБОРКА В БЛОККЕРЕ" sub="таймер + подсчёт очков без кода" accentBg={false} y={248} />
							<MockMozgPhone local={f - s5} />
						</g>
					)}

					{/* Финальная петля после QR */}
					{f >= s7 + 12 && (
						<g>
							<TopHookPill label="ПРОВЕРЬ СВОЮ СКОРОСТЬ" sub="ссылка в профиле ↑" />
							<rect x={136} y={540} width={736} height={360} rx={48} fill="#FFFFFF" stroke={INK} strokeWidth={10} />
							<text x={504} y={760} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={124} fill="#2E9B5F">
								КРАСНЫЙ
							</text>
							<BlokkerMiniFooter />
						</g>
					)}
				</Cam>

				{showQr && (
					<QrMagnetCard
						at={s6}
						qrFile="reels-gen/qr-mozg.png"
						headline="Пройди все 5 раундов"
						subline="Узнай свой индекс внимания за 15 секунд"
						shortUrl="blokker.ru/s/mozg"
					/>
				)}

				<RetentionBar totalFrames={REEL01_DURATION} y={236} />
				<ScreenDiveOverlay at={s5 - 6} dur={14} />
				<FilmOverlay vignette={0.28} />
			</Svg>
			<ReelSubtitles words={TIMING.words} y={1435} />
		</AbsoluteFill>
	);
};

export const Reel01Stroop: React.FC = () => <StroopContent />;

export const Reel01Cover: React.FC = () => (
	<Svg bg={CREAM}>
		<StroopBackground />
		<TopHookPill label="92% ОШИБАЮТСЯ НА 3-Й!" sub="тест Струпа за 15 секунд" y={300} />
		<rect x={108} y={560} width={864} height={490} rx={52} fill="#FFFFFF" stroke={INK} strokeWidth={14} style={{filter: 'drop-shadow(0 24px 0 rgba(29,27,24,0.25))'}} />
		<text x={540} y={848} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={164} fill="#2E9B5F" letterSpacing="-4">
			СИНИЙ
		</text>
		<rect x={180} y={1110} width={720} height={112} rx={36} fill={YELLOW} stroke={INK} strokeWidth={8} />
		<text x={540} y={1182} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={46} fill={INK}>
			Назови ЦВЕТ, а не слово!
		</text>
		<BlokkerIcon x={486} y={1340} size={108} />
	</Svg>
);
