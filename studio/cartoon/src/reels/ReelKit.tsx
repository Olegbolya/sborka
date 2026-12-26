import React from 'react';
import {Audio, Sequence, getInputProps, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {ACCENT, BlokkerIcon, CREAM, H, INK, Svg, W, YELLOW, usePreload} from '../shared/episodes/kit';

export const FONT_STACK = 'Inter, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export type TimingSegment = {
	id: string;
	file: string;
	text: string;
	from: number;
	durationInFrames: number;
	end: number;
};

export type TimingWord = {
	word: string;
	from: number;
	to: number;
	accent: boolean;
};

export type ReelTiming = {
	id: string;
	engine: string;
	voice: string;
	fps: number;
	durationInFrames: number;
	durationSec: number;
	segments: TimingSegment[];
	words: TimingWord[];
};

export type SfxCue = {
	at: number;
	file: 'pop.wav' | 'whoosh.wav' | 'click.wav' | 'tick.wav' | 'ding.wav' | 'buzz.wav';
	volume?: number;
};

/** Безопасная озвучка: сегменты голоса, зацикленный бит (с паузой перед финальным панчлайном) и синхронные SFX. */
export const ReelAudioTrack: React.FC<{
	timing: ReelTiming;
	beatFile: 'beat-tech.wav' | 'beat-comedy.wav';
	sfxCues?: SfxCue[];
	punchlineStart?: number;
}> = ({timing, beatFile, sfxCues = [], punchlineStart}) => {
	const total = timing.durationInFrames;
	const dropAt = punchlineStart ?? Math.max(0, total - 55);
	const beatVolume = (f: number) => {
		if (f >= dropAt - 8 && f < dropAt + 14) {
			return interpolate(f, [dropAt - 8, dropAt], [0.11, 0.015], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
		}
		if (f > total - 10) {
			return interpolate(f, [total - 10, total], [0.11, 0.02], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
		}
		return 0.11;
	};
	return (
		<>
			<Audio src={staticFile(`reels-gen/sfx/${beatFile}`)} loop volume={beatVolume} />
			{(getInputProps() as {voice?: boolean}).voice === false
				? null
				: timing.segments.map((seg) => (
						<Sequence key={seg.id} from={seg.from} durationInFrames={seg.durationInFrames + 2}>
							<Audio src={staticFile(seg.file)} volume={1} />
						</Sequence>
					))}
			{sfxCues.map((cue, i) => (
				<Sequence key={`${cue.file}-${cue.at}-${i}`} from={Math.max(0, cue.at)} durationInFrames={36}>
					<Audio src={staticFile(`reels-gen/sfx/${cue.file}`)} volume={cue.volume ?? 0.42} />
				</Sequence>
			))}
		</>
	);
};

/** Пословные субтитры с кириллическим жирным fallback-стеком и защитой от выхода за края кадра. */
export const ReelSubtitles: React.FC<{
	words: TimingWord[];
	y?: number;
	hideDuring?: [number, number][];
}> = ({words, y = 1435, hideDuring = []}) => {
	const f = useCurrentFrame();
	if (hideDuring.some(([a, b]) => f >= a && f < b)) return null;
	const cur = words.find((w) => f >= w.from && f < w.to);
	if (!cur) return null;
	const local = f - cur.from;
	const s = interpolate(local, [0, 3], [0.8, 1], {extrapolateRight: 'clamp'});
	const size = cur.word.length > 13 ? 74 : cur.word.length > 10 ? 88 : 108;
	return (
		<Svg bg="transparent">
			<g transform={`translate(${W / 2 - 20} ${y}) scale(${s})`}>
				<text
					x={0}
					y={0}
					textAnchor="middle"
					fontFamily={FONT_STACK}
					fontWeight={900}
					fontSize={size}
					letterSpacing="-2"
					fill={cur.accent ? ACCENT : '#FFFFFF'}
					stroke={INK}
					strokeWidth={22}
					strokeLinejoin="round"
					paintOrder="stroke"
					style={{filter: 'drop-shadow(0 8px 0 rgba(0,0,0,0.28))'}}
				>
					{cur.word}
				</text>
			</g>
		</Svg>
	);
};

/** Верхний бейдж хука (строго ниже y=260, чтобы не перекрывался интерфейсом Reels/Shorts). */
export const TopHookPill: React.FC<{
	label: string;
	sub?: string;
	accentBg?: boolean;
	y?: number;
}> = ({label, sub, accentBg = true, y = 278}) => (
	<g>
		<rect
			x={96}
			y={y}
			width={816}
			height={sub ? 116 : 82}
			rx={28}
			fill={accentBg ? ACCENT : INK}
			stroke={INK}
			strokeWidth={6}
			style={{filter: 'drop-shadow(0 10px 0 rgba(29,27,24,0.22))'}}
		/>
		<text
			x={504}
			y={y + (sub ? 52 : 54)}
			textAnchor="middle"
			fontFamily={FONT_STACK}
			fontWeight={900}
			fontSize={40}
			fill="#FFFFFF"
		>
			{label}
		</text>
		{sub && (
			<text
				x={504}
				y={y + 94}
				textAnchor="middle"
				fontFamily={FONT_STACK}
				fontWeight={800}
				fontSize={28}
				fill={YELLOW}
			>
				{sub}
			</text>
		)}
	</g>
);

/** Фирменный переход «нырок в экран» с кольцевым бликом. */
export const ScreenDiveOverlay: React.FC<{at: number; dur?: number}> = ({at, dur = 14}) => {
	const f = useCurrentFrame();
	if (f < at || f > at + dur) return null;
	const k = (f - at) / dur;
	const r = interpolate(k, [0, 0.5, 1], [60, 1450, 2200]);
	const op = interpolate(k, [0, 0.45, 1], [0, 0.92, 0]);
	return (
		<g opacity={op} pointerEvents="none">
			<circle cx={W / 2} cy={H / 2 - 40} r={r} fill="none" stroke={ACCENT} strokeWidth={80} />
			<rect width={W} height={H} fill={CREAM} opacity={interpolate(k, [0.35, 0.55, 1], [0, 0.75, 0])} />
		</g>
	);
};

/** Прогресс-бар удержания в безопасной зоне над контентом. */
export const RetentionBar: React.FC<{totalFrames: number; y?: number}> = ({totalFrames, y = 248}) => {
	const f = useCurrentFrame();
	const w = interpolate(f, [0, totalFrames], [0, 816], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	return (
		<g>
			<rect x={96} y={y} width={816} height={12} rx={6} fill="rgba(29,27,24,0.18)" />
			<rect x={96} y={y} width={w} height={12} rx={6} fill={ACCENT} />
		</g>
	);
};

/** Анимированный палец-курсор для показа кликов в интерфейсе Блоккера. */
export const TapFinger: React.FC<{x: number; y: number; tapping?: boolean}> = ({x, y, tapping = false}) => {
	const s = tapping ? 0.84 : 1;
	return (
		<g transform={`translate(${x} ${y}) scale(${s})`}>
			{tapping && <circle cx={0} cy={0} r={44} fill={ACCENT} opacity={0.32} />}
			{tapping && <circle cx={0} cy={0} r={24} fill="none" stroke={ACCENT} strokeWidth={6} />}
			<circle cx={0} cy={0} r={18} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<path d="M10,12 L42,48 L22,56 L6,26 Z" fill="#FFFFFF" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
		</g>
	);
};

/**
 * Высококонверсионная карточка с рабочим QR-кодом строго в безопасной зоне:
 * x: 140..900 (запас справа 180 px под лайки), y: 290..1220 (запас сверху и над субтитрами y=1435).
 */
export const QrMagnetCard: React.FC<{
	at: number;
	qrFile: string;
	headline: string;
	subline: string;
	shortUrl: string;
	badge?: string;
}> = ({at, qrFile, headline, subline, shortUrl, badge = '15 СЕК · БЕЗ РЕГИСТРАЦИИ'}) => {
	const qrUrls = React.useMemo(() => [staticFile(qrFile)], [qrFile]);
	usePreload(qrUrls);
	const f = useCurrentFrame();
	const {fps} = useVideoConfig();
	const local = Math.max(0, f - at);
	const pop = spring({frame: local, fps, config: {damping: 14, stiffness: 170}, from: 0.85});
	const pulse = 1 + Math.sin(local / 5) * 0.025;
	const cardW = 736;
	const cardH = 886;
	const cardX = 128; // центр ~496, правый край 864 (отступ от правого края 216 px — безопасно для кнопок лайков)
	const cardY = 304;
	const qrSize = 468; // огромный, стабильно читается после H.264 сжатия
	const qrX = cardX + (cardW - qrSize) / 2;
	const qrY = cardY + 210;

	return (
		<g transform={`translate(${cardX + cardW / 2} ${cardY + cardH / 2}) scale(${pop}) translate(${-(cardX + cardW / 2)} ${-(cardY + cardH / 2)})`}>
			<rect width={W} height={H} fill="#141311" opacity={0.42} />
			<rect
				x={cardX}
				y={cardY}
				width={cardW}
				height={cardH}
				rx={48}
				fill={CREAM}
				stroke={INK}
				strokeWidth={10}
				style={{filter: 'drop-shadow(0 22px 0 rgba(20,19,17,0.38))'}}
			/>
			{/* Шапка карточки */}
			<BlokkerIcon x={cardX + 44} y={cardY + 38} size={58} />
			<text x={cardX + 120} y={cardY + 76} fontFamily={FONT_STACK} fontWeight={900} fontSize={40} fill={INK}>
				Блоккер
			</text>
			<rect x={cardX + cardW - 356} y={cardY + 42} width={316} height={50} rx={25} fill={YELLOW} stroke={INK} strokeWidth={4} />
			<text x={cardX + cardW - 198} y={cardY + 75} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={20} fill={INK}>
				{badge}
			</text>

			{/* Заголовок */}
			<text x={cardX + cardW / 2} y={cardY + 146} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={42} fill={INK}>
				{headline}
			</text>
			<text x={cardX + cardW / 2} y={cardY + 186} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={700} fontSize={26} fill="#5C564D">
				{subline}
			</text>

			{/* Контрастная рамка под QR (без перекрытий и теней внутри QR!) */}
			<rect x={qrX - 14} y={qrY - 14} width={qrSize + 28} height={qrSize + 28} rx={28} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<image href={staticFile(qrFile)} x={qrX} y={qrY} width={qrSize} height={qrSize} preserveAspectRatio="xMidYMid meet" />

			{/* Адрес и CTA */}
			<g transform={`translate(${cardX + cardW / 2} ${cardY + 778}) scale(${pulse}) translate(${-(cardX + cardW / 2)} ${-(cardY + 778)})`}>
				<rect x={cardX + 64} y={cardY + 718} width={cardW - 128} height={82} rx={26} fill={ACCENT} stroke={INK} strokeWidth={6} />
				<text x={cardX + cardW / 2} y={cardY + 772} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={42} fill="#FFFFFF">
					{shortUrl}
				</text>
			</g>
			<text x={cardX + cardW / 2} y={cardY + 848} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={25} fill={INK}>
				Зажми экран → сканируй QR или ссылка в профиле ↑
			</text>
		</g>
	);
};

/** Чистая финальная плашка (не дольше 0.5–0.8 с) */
export const BlokkerMiniFooter: React.FC = () => (
	<g>
		<rect x={312} y={1310} width={384} height={58} rx={29} fill={INK} opacity={0.9} />
		<BlokkerIcon x={332} y={1321} size={36} />
		<text x={384} y={1349} fontFamily={FONT_STACK} fontWeight={800} fontSize={26} fill="#FFFFFF">
			blokker.ru · бесплатно
		</text>
	</g>
);

export const ReelVignette: React.FC<{opacity?: number}> = ({opacity = 0.3}) => (
	<g pointerEvents="none">
		<defs>
			<radialGradient id="reel-vig" cx="0.5" cy="0.48" r="0.75">
				<stop offset="0.55" stopColor="#000" stopOpacity={0} />
				<stop offset="1" stopColor="#000" stopOpacity={opacity} />
			</radialGradient>
		</defs>
		<rect width={W} height={H} fill="url(#reel-vig)" />
	</g>
);

export {ACCENT, CREAM, H, INK, W, YELLOW};
