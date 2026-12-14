import React from 'react';
import {Easing, continueRender, delayRender, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {ACCENT, CREAM, INK, YELLOW, squircle} from '../characters/primitives';
import {H, W} from '../backgrounds/Room';

export const FPS = 30;
export const ease = Easing.bezier(0.45, 0, 0.2, 1);
export const lerp = (f: number, [a, b]: [number, number], [c, d]: [number, number], e = ease) =>
	interpolate(f, [a, b], [c, d], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: e});

/** Камера: масштаб s вокруг точки (cx, cy), с которой кадр центрируется. */
export const Cam: React.FC<{s?: number; cx?: number; cy?: number; rot?: number; children: React.ReactNode}> = ({s = 1, cx = W / 2, cy = H / 2, rot = 0, children}) => (
	<g transform={`translate(${W / 2} ${H / 2}) rotate(${rot}) scale(${s}) translate(${-cx} ${-cy})`}>{children}</g>
);

/** Лёгкое «дыхание» персонажа, чтобы кадр не был статичным. */
export const Breath: React.FC<{phase?: number; amp?: number; children: React.ReactNode}> = ({phase = 0, amp = 4, children}) => {
	const f = useCurrentFrame();
	return <g transform={`translate(0 ${Math.sin(f / 9 + phase) * amp})`}>{children}</g>;
};

/** Моргание раз в ~3 с. */
export const useBlink = (offset = 0) => {
	const f = useCurrentFrame() + offset;
	return f % 95 < 4;
};

export const Pop: React.FC<{at: number; x: number; y: number; children: React.ReactNode; from?: number}> = ({at, x, y, children, from = 0.6}) => {
	const f = useCurrentFrame();
	const {fps} = useVideoConfig();
	const s = f < at ? 0 : spring({frame: f - at, fps, config: {damping: 11, stiffness: 180}, from});
	return <g transform={`translate(${x} ${y}) scale(${s}) translate(${-x} ${-y})`}>{children}</g>;
};

export const Svg: React.FC<{children: React.ReactNode; bg?: string}> = ({children, bg = '#000'}) => (
	<svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" style={{position: 'absolute', inset: 0, background: bg}}>
		{children}
	</svg>
);

/* ───────────── Субтитры по одному слову ───────────── */
export type Line = {at: number; text: string; accent?: string[]; wordFrames?: number};

/** Раскладывает реплики на слова с таймингом (~2,8 слова/с). После озвучки заменяется на тайминг из Whisper. */
export const wordsOf = (lines: Line[]) =>
	lines.flatMap((l) => {
		const words = l.text.split(/\s+/).filter((w) => w && w !== '—');
		const step = l.wordFrames ?? 10.5;
		return words.map((w, i) => {
			const clean = w.replace(/[.,:!?…]/g, '');
			return {
				word: clean,
				from: Math.round(l.at + i * step),
				to: Math.round(l.at + (i + 1) * step + (i === words.length - 1 ? 10 : 0)),
				accent: (l.accent ?? []).includes(clean),
			};
		});
	});

export type Word = {word: string; from: number; to: number; accent: boolean};

/** Субтитры по слову: либо из реплик (расчётный темп), либо готовый пословный тайминг по озвучке. */
export const Subtitles: React.FC<{lines?: Line[]; words?: Word[]; y?: number}> = ({lines = [], words: given, y = 1450}) => {
	const f = useCurrentFrame();
	const words = React.useMemo(() => given ?? wordsOf(lines), [lines, given]);
	const cur = words.find((w) => f >= w.from && f < w.to);
	if (!cur) return null;
	const local = f - cur.from;
	const s = interpolate(local, [0, 3], [0.8, 1], {extrapolateRight: 'clamp'});
	return (
		<Svg bg="transparent">
			<g transform={`translate(${W / 2} ${y}) scale(${s})`}>
				<text
					x={0}
					y={0}
					textAnchor="middle"
					fontFamily="Inter"
					fontWeight={900}
					fontSize={cur.word.length > 11 ? 100 : 118}
					letterSpacing="-3"
					fill={cur.accent ? ACCENT : '#fff'}
					stroke={INK}
					strokeWidth={22}
					strokeLinejoin="round"
					paintOrder="stroke"
					style={{filter: 'drop-shadow(0 8px 0 rgba(0,0,0,0.25))'}}
				>
					{cur.word}
				</text>
			</g>
		</Svg>
	);
};

/* ───────────── Телефон ───────────── */
export const Phone: React.FC<{x: number; y: number; w: number; h: number; children?: React.ReactNode; screen?: string; id: string}> = ({x, y, w, h, children, screen = '#F3EFE7', id}) => (
	<g>
		<rect x={x - 18} y={y - 18} width={w + 36} height={h + 36} rx={70} fill="#141311" stroke={INK} strokeWidth={8} />
		<defs>
			<clipPath id={id}>
				<rect x={x} y={y} width={w} height={h} rx={52} />
			</clipPath>
		</defs>
		<rect x={x} y={y} width={w} height={h} rx={52} fill={screen} />
		<g clipPath={`url(#${id})`}>{children}</g>
		<rect x={x + w / 2 - 70} y={y + 16} width={140} height={34} rx={17} fill="#141311" />
	</g>
);

/** Иконка Блоккера по брендбуку (без теней и обводок). */
export const BlokkerIcon: React.FC<{x: number; y: number; size: number}> = ({x, y, size}) => {
	const k = size / 64;
	return (
		<g transform={`translate(${x} ${y}) scale(${k})`}>
			<rect width={64} height={64} rx={14} fill={ACCENT} />
			<rect x={12} y={12} width={18} height={18} rx={5} fill="#FFFFFF" />
			<rect x={34} y={12} width={18} height={18} rx={9} fill={YELLOW} />
			<rect x={12} y={34} width={40} height={18} rx={5} fill="#FFFFFF" fillOpacity={0.85} />
		</g>
	);
};

/** Аватар-голова героя для чатов и уведомлений. */
export const Avatar: React.FC<{x: number; y: number; r: number; color: string}> = ({x, y, r, color}) => (
	<g>
		<circle cx={x} cy={y} r={r} fill={color} />
		<path d={squircle(x, y + r * 0.08, r * 1.1, r * 1.0)} fill="#FFFDF7" stroke={INK} strokeWidth={3} />
		<circle cx={x - r * 0.2} cy={y + r * 0.05} r={r * 0.08} fill={INK} />
		<circle cx={x + r * 0.2} cy={y + r * 0.05} r={r * 0.08} fill={INK} />
	</g>
);

/** Плашка-уведомление сверху экрана. */
export const Notice: React.FC<{y: number; title: string; text: string; color: string; at: number; time?: string}> = ({y, title, text, color, at, time = 'сейчас'}) => {
	const f = useCurrentFrame();
	const {fps} = useVideoConfig();
	const p = f < at ? 0 : spring({frame: f - at, fps, config: {damping: 14, stiffness: 160}});
	const yy = interpolate(p, [0, 1], [-260, y]);
	return (
		<g transform={`translate(0 ${yy})`} opacity={p}>
			<rect x={70} y={0} width={940} height={150} rx={40} fill="#FFFFFF" stroke={INK} strokeWidth={5} style={{filter: 'drop-shadow(0 12px 18px rgba(0,0,0,0.25))'}} />
			<BlokkerIcon x={100} y={43} size={64} />
			<text x={190} y={62} fontFamily="Inter" fontWeight={700} fontSize={30} fill="#6B665D">
				{title}
			</text>
			<Avatar x={214} y={104} r={20} color={color} />
			<text x={248} y={116} fontFamily="Inter" fontWeight={900} fontSize={40} fill={INK}>
				{text}
			</text>
			<text x={980} y={62} textAnchor="end" fontFamily="Inter" fontWeight={600} fontSize={26} fill="#6B665D">
				{time}
			</text>
		</g>
	);
};

/** «Тук-тук», «дзынь» — звукоподражания в кадре. */
export const Sfx: React.FC<{text: string; x: number; y: number; at: number; dur?: number; rot?: number; size?: number}> = ({text, x, y, at, dur = 18, rot = -8, size = 56}) => {
	const f = useCurrentFrame();
	if (f < at || f > at + dur) return null;
	const k = f - at;
	const s = interpolate(k, [0, 4, dur], [0.4, 1.1, 1], {extrapolateRight: 'clamp'});
	const o = interpolate(k, [dur - 5, dur], [1, 0], {extrapolateLeft: 'clamp'});
	return (
		<g transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`} opacity={o}>
			<text textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={size} fill={YELLOW} stroke={INK} strokeWidth={10} paintOrder="stroke" strokeLinejoin="round">
				{text}
			</text>
		</g>
	);
};

/** Белая вспышка на склейке. */
export const Flash: React.FC<{at: number; dur?: number; color?: string}> = ({at, dur = 6, color = '#fff'}) => {
	const f = useCurrentFrame();
	const o = interpolate(f, [at - 1, at, at + dur], [0, 0.9, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	return o > 0 ? <rect width={W} height={H} fill={color} opacity={o} /> : null;
};

export {ACCENT, CREAM, INK, YELLOW, W, H};

/**
 * Предзагрузка картинок, которые вставлены в SVG через <image>: Remotion ждёт только свои <Img>,
 * поэтому без предзагрузки кадр иногда рендерится до загрузки картинки (пусто вместо панели).
 */
export const usePreload = (urls: string[]) => {
	const [handle] = React.useState(() => delayRender('preload images'));
	React.useEffect(() => {
		let left = urls.length;
		if (left === 0) {
			continueRender(handle);
			return;
		}
		urls.forEach((u) => {
			const im = new Image();
			const done = () => {
				left -= 1;
				if (left === 0) continueRender(handle);
			};
			im.onload = () => (im.decode ? im.decode().then(done, done) : done());
			im.onerror = done;
			im.src = u;
		});
	}, [handle, urls]);
};
