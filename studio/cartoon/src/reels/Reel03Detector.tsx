import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {BlokkerIcon, Cam, Pop, Svg} from '../shared/episodes/kit';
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
	ReelVignette,
	RetentionBar,
	ScreenDiveOverlay,
	SfxCue,
	TapFinger,
	TopHookPill,
	W,
	YELLOW,
} from './ReelKit';
import timingJson from './timing/reel03-timing.json';

const TIMING = timingJson as ReelTiming;
export const REEL03_DURATION = TIMING.durationInFrames;

const segStart = (idx: number, fallback: number) => TIMING.segments[idx]?.from ?? fallback;

const SplitBar: React.FC<{
	title: string;
	leftLabel: string;
	rightLabel: string;
	leftPct: number;
	rightPct: number;
	local: number;
	y: number;
}> = ({title, leftLabel, rightLabel, leftPct, rightPct, local, y}) => {
	const p = interpolate(local, [8, 42], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const barW = 688;
	const lw = Math.max(96, barW * (leftPct / 100) * p);
	const rw = Math.max(96, barW * (rightPct / 100) * p);
	return (
		<g>
			<rect x={112} y={y} width={784} height={310} rx={42} fill="#FFFFFF" stroke={INK} strokeWidth={8} style={{filter: 'drop-shadow(0 16px 0 rgba(20,19,17,0.18))'}} />
			<text x={160} y={y + 68} fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={INK}>
				{title}
			</text>
			{/* Удобные */}
			<text x={160} y={y + 126} fontFamily={FONT_STACK} fontWeight={800} fontSize={26} fill="#5C564D">
				{leftLabel}
			</text>
			<rect x={160} y={y + 140} width={barW} height={46} rx={16} fill="#EFEAE1" />
			<rect x={160} y={y + 140} width={lw} height={46} rx={16} fill="#7B8794" />
			<text x={160 + lw - 16} y={y + 173} textAnchor="end" fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill="#FFFFFF">
				{Math.round(leftPct * p)}%
			</text>
			{/* Стратеги */}
			<text x={160} y={y + 224} fontFamily={FONT_STACK} fontWeight={800} fontSize={26} fill={ACCENT}>
				{rightLabel}
			</text>
			<rect x={160} y={y + 238} width={barW} height={46} rx={16} fill="#EFEAE1" />
			<rect x={160} y={y + 238} width={rw} height={46} rx={16} fill={ACCENT} />
			<text x={160 + rw + 14} y={y + 271} fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill={INK}>
				{Math.round(rightPct * p)}%
			</text>
		</g>
	);
};

const MockDetectorPhone: React.FC<{local: number}> = ({local}) => {
	const val = interpolate(local, [16, 78], [2, 8], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const knobX = 260 + ((val - 1) / 9) * 488;
	return (
		<g>
			<rect x={156} y={356} width={696} height={910} rx={56} fill="#141311" stroke={INK} strokeWidth={10} />
			<rect x={180} y={380} width={648} height={862} rx={42} fill={CREAM} />
			<BlokkerIcon x={220} y={432} size={46} />
			<text x={282} y={466} fontFamily={FONT_STACK} fontWeight={900} fontSize={30} fill={INK}>
				Детектор решений
			</text>
			<rect x={220} y={512} width={568} height={14} rx={7} fill="#E5DFD5" />
			<rect x={220} y={512} width={454} height={14} rx={7} fill={ACCENT} />

			<text x={504} y={584} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill={ACCENT}>
				СИТУАЦИЯ 3 · РЕШАЮЩАЯ
			</text>
			<text x={504} y={644} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={32} fill={INK}>
				Насколько легко сказать «НЕТ»?
			</text>

			{/* Шкала-слайдер */}
			<rect x={260} y={736} width={488} height={18} rx={9} fill="#DDD5C7" />
			<rect x={260} y={736} width={knobX - 260} height={18} rx={9} fill={ACCENT} />
			<circle cx={knobX} cy={745} r={30} fill={YELLOW} stroke={INK} strokeWidth={6} />
			<text x={260} y={810} fontFamily={FONT_STACK} fontWeight={800} fontSize={24} fill="#6B665D">
				1 · сложно
			</text>
			<text x={748} y={810} textAnchor="end" fontFamily={FONT_STACK} fontWeight={800} fontSize={24} fill="#6B665D">
				10 · легко
			</text>

			<rect x={384} y={850} width={240} height={106} rx={30} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<text x={504} y={922} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={58} fill={INK}>
				{Math.round(val)} / 10
			</text>

			<rect x={252} y={1020} width={504} height={92} rx={28} fill={ACCENT} stroke={INK} strokeWidth={6} />
			<text x={504} y={1078} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={34} fill="#FFFFFF">
				Открыть мой архетип
			</text>
			<TapFinger x={knobX} y={760} tapping={local > 20 && local < 80} />
		</g>
	);
};

export const Reel03Detector: React.FC = () => {
	const f = useCurrentFrame();
	const {fps} = useVideoConfig();

	const s1 = segStart(0, 0);
	const s2 = segStart(1, 105);
	const s3 = segStart(2, 260);
	const s4 = segStart(3, 395);
	const s5 = segStart(4, 510);
	const s6 = segStart(5, 635);
	const s7 = segStart(6, 770);

	const showPhone = f >= s5 && f < s6;
	const showQr = f >= s6 && f < s7 + 12;
	const push = showQr ? 1 : interpolate(f, [0, REEL03_DURATION], [1.0, 1.07]);

	const sfxCues: SfxCue[] = [
		{at: s1 + 4, file: 'pop.wav'},
		{at: s2, file: 'whoosh.wav'},
		{at: s2 + 28, file: 'tick.wav'},
		{at: s3, file: 'whoosh.wav'},
		{at: s4, file: 'buzz.wav', volume: 0.42},
		{at: s5 - 4, file: 'whoosh.wav', volume: 0.52},
		{at: s5 + 52, file: 'ding.wav', volume: 0.4},
		{at: s6, file: 'pop.wav', volume: 0.45},
	];

	return (
		<AbsoluteFill style={{backgroundColor: '#161513'}}>
			<ReelAudioTrack timing={TIMING} beatFile="beat-tech.wav" sfxCues={sfxCues} punchlineStart={s7} />
			<Svg bg="#161513">
				<Cam s={push} cx={504} cy={880}>
					{/* Фон */}
					<rect width={W} height={H} fill="#161513" />
					<circle cx={200} cy={460} r={340} fill={ACCENT} opacity={0.14} />
					<circle cx={860} cy={1260} r={320} fill={YELLOW} opacity={0.11} />

					{f < s2 && (
						<g>
							<TopHookPill label="КТО ТЫ В ДЕНЬГАХ?" sub="детектор решений: 11% vs 89%" y={282} />
							<g transform={`translate(504 790) scale(${spring({frame: f, fps, config: {damping: 12}, from: 0.8})}) translate(-504 -790)`}>
								<rect x={112} y={500} width={368} height={540} rx={44} fill="#2A2723" stroke="#6B665D" strokeWidth={8} />
								<text x={296} y={718} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={120} fill="#FFFFFF">
									89%
								</text>
								<text x={296} y={806} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={36} fill="#CFC8BC">
									«УДОБНЫЕ»
								</text>
								<text x={296} y={862} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={700} fontSize={26} fill="#9C9589">
									боятся отказать
								</text>

								<rect x={528} y={500} width={368} height={540} rx={44} fill={ACCENT} stroke={YELLOW} strokeWidth={10} />
								<text x={712} y={718} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={120} fill="#FFFFFF">
									11%
								</text>
								<text x={712} y={806} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={YELLOW}>
									СТРАТЕГИ
								</text>
								<text x={712} y={862} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={700} fontSize={26} fill="#FFFFFF">
									держат границы
								</text>
							</g>
						</g>
					)}

					{f >= s2 && f < s3 && (
						<g>
							<TopHookPill label="ВОПРОС 1 ИЗ 3" sub="проверь себя честно" accentBg={false} y={282} />
							<SplitBar
								title="Просят 30 000 ₽ до пятницы:"
								leftLabel="Удобный: скинет молча"
								rightLabel="Стратег: срок и расписка"
								leftPct={84}
								rightPct={16}
								local={f - s2}
								y={480}
							/>
							<rect x={112} y={840} width={784} height={190} rx={36} fill={YELLOW} stroke={INK} strokeWidth={8} />
							<text x={504} y={950} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={42} fill={INK}>
								А как ответил бы ты?
							</text>
						</g>
					)}

					{f >= s3 && f < s4 && (
						<g>
							<TopHookPill label="ВОПРОС 2 ИЗ 3" sub="работа и личное время" accentBg={false} y={282} />
							<SplitBar
								title="Правка в 18:55 («там 5 минут»):"
								leftLabel="Удобный: остаётся до ночи"
								rightLabel="Стратег: просит отгул"
								leftPct={89}
								rightPct={11}
								local={f - s3}
								y={480}
							/>
							<rect x={112} y={840} width={784} height={190} rx={36} fill={ACCENT} stroke={INK} strokeWidth={8} />
							<text x={504} y={950} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={40} fill="#FFFFFF">
								Дальше — решающий №3 🔒
							</text>
						</g>
					)}

					{f >= s4 && f < s5 && (
						<g>
							<TopHookPill label="ВОПРОС №3 ЗАКРЫТ" sub="он и решает твой архетип" y={282} />
							<Pop at={s4} x={504} y={760}>
								<rect x={136} y={488} width={736} height={540} rx={48} fill="#FFFFFF" stroke={YELLOW} strokeWidth={12} />
								<circle cx={504} cy={670} r={74} fill={INK} />
								<rect x={464} y={658} width={80} height={60} rx={14} fill={YELLOW} />
								<path d="M480,658 V634 A24,24 0 0 1 528,634 V658" fill="none" stroke={YELLOW} strokeWidth={12} />
								<text x={504} y={830} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={48} fill={INK}>
									Узнай свой балл (из 8)
								</text>
								<text x={504} y={898} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={30} fill="#6B665D">
									Удобный · Дипломат · Холодный стратег
								</text>
							</Pop>
						</g>
					)}

					{showPhone && (
						<g>
							<TopHookPill label="ТЕСТ В БЛОККЕРЕ" sub="3 экрана · ноль регистрации" accentBg={false} y={248} />
							<MockDetectorPhone local={f - s5} />
						</g>
					)}

					{f >= s7 + 12 && (
						<g>
							<TopHookPill label="НАПИШИ СВОЙ БАЛЛ" sub="в комментариях ↓" />
							<rect x={156} y={560} width={696} height={320} rx={44} fill="#FFFFFF" stroke={YELLOW} strokeWidth={10} />
							<text x={504} y={750} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={112} fill={ACCENT}>
								11% vs 89%
							</text>
							<BlokkerMiniFooter />
						</g>
					)}
				</Cam>

				{showQr && (
					<QrMagnetCard
						at={s6}
						qrFile="reels-gen/qr-detektor.png"
						headline="Открой вопрос №3"
						subline="Узнай свой архетип решений за 15 секунд"
						shortUrl="blokker.ru/s/detektor"
					/>
				)}

				<RetentionBar totalFrames={REEL03_DURATION} y={232} />
				<ScreenDiveOverlay at={s5 - 6} dur={14} />
				<ReelVignette opacity={0.3} />
			</Svg>
			<ReelSubtitles words={TIMING.words} y={1435} />
		</AbsoluteFill>
	);
};

export const Reel03Cover: React.FC = () => (
	<Svg bg="#161513">
		<circle cx={220} cy={520} r={360} fill={ACCENT} opacity={0.18} />
		<circle cx={880} cy={1300} r={340} fill={YELLOW} opacity={0.14} />
		<TopHookPill label="КТО ТЫ В ДЕНЬГАХ?" sub="тест на скрытый расчёт · 15 сек" y={300} />
		<rect x={100} y={540} width={410} height={540} rx={46} fill="#2A2723" stroke="#6B665D" strokeWidth={10} />
		<text x={305} y={770} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={128} fill="#FFFFFF">
			89%
		</text>
		<text x={305} y={860} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill="#CFC8BC">
			УДОБНЫЕ
		</text>
		<rect x={570} y={540} width={410} height={540} rx={46} fill={ACCENT} stroke={YELLOW} strokeWidth={12} />
		<text x={775} y={770} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={128} fill="#FFFFFF">
			11%
		</text>
		<text x={775} y={860} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={YELLOW}>
			СТРАТЕГИ
		</text>
		<BlokkerIcon x={492} y={1200} size={96} />
	</Svg>
);
