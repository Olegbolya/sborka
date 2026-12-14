import React from 'react';
import {INK} from '../characters/primitives';
import {BACK, H, VP, W, ext, floorY, poly} from '../backgrounds/Room';
import type {Pt} from '../backgrounds/Room';

/**
 * Локации офисной ветки. Одна точка схода, нарисованное пространство с глубиной:
 * стены с фактурой, свет из окна и потолочных ламп, блики на полу, реквизит с русскими надписями.
 * Задний план слегка размыт (глубина резкости), поверх — виньетка, лучи и зерно.
 */

const ACC = '#E4572E';
const rnd = (i: number) => {
	const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
	return x - Math.floor(x);
};

export const SetDefs: React.FC = () => (
	<defs>
		<filter id="s-dof" x="-5%" y="-5%" width="110%" height="110%">
			<feGaussianBlur stdDeviation="1.3" />
		</filter>
		<filter id="s-blur6" x="-20%" y="-20%" width="140%" height="140%">
			<feGaussianBlur stdDeviation="6" />
		</filter>
		<filter id="s-blur14" x="-30%" y="-30%" width="160%" height="160%">
			<feGaussianBlur stdDeviation="14" />
		</filter>
		<filter id="s-grain" x="0" y="0" width="100%" height="100%">
			<feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves={2} seed={4} result="n" />
			<feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 0" />
		</filter>
		<radialGradient id="s-vig" cx="0.5" cy="0.52" r="0.78">
			<stop offset="0.55" stopColor="#000" stopOpacity="0" />
			<stop offset="1" stopColor="#0A0A14" stopOpacity="0.55" />
		</radialGradient>
		<linearGradient id="s-ray" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0" stopColor="#FFF1CF" stopOpacity="0.5" />
			<stop offset="1" stopColor="#FFF1CF" stopOpacity="0" />
		</linearGradient>
		<linearGradient id="s-glass" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0" stopColor="#fff" stopOpacity="0.26" />
			<stop offset="0.45" stopColor="#fff" stopOpacity="0.04" />
			<stop offset="0.55" stopColor="#fff" stopOpacity="0.14" />
			<stop offset="1" stopColor="#fff" stopOpacity="0" />
		</linearGradient>
		<linearGradient id="s-sky" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0" stopColor="#141A3E" />
			<stop offset="0.6" stopColor="#3B3F7A" />
			<stop offset="1" stopColor="#7C6A9E" />
		</linearGradient>
		<linearGradient id="s-lamp" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0" stopColor="#FFF6DD" stopOpacity="0.9" />
			<stop offset="1" stopColor="#FFF6DD" stopOpacity="0" />
		</linearGradient>
		<radialGradient id="s-glow" cx="0.5" cy="0.5" r="0.5">
			<stop offset="0" stopColor="#FFE2A8" stopOpacity="0.8" />
			<stop offset="1" stopColor="#FFE2A8" stopOpacity="0" />
		</radialGradient>
		<radialGradient id="s-glow-blue" cx="0.5" cy="0.5" r="0.5">
			<stop offset="0" stopColor="#7FB8FF" stopOpacity="0.7" />
			<stop offset="1" stopColor="#7FB8FF" stopOpacity="0" />
		</radialGradient>
		<linearGradient id="s-wall-grad" x1="0" y1="0" x2="1" y2="0">
			<stop offset="0" stopColor="#000" stopOpacity="0.22" />
			<stop offset="0.35" stopColor="#000" stopOpacity="0" />
			<stop offset="1" stopColor="#000" stopOpacity="0.14" />
		</linearGradient>
	</defs>
);

/** Виньетка, лучи света, зерно: поверх всей сцены, включая героев. */
export const Atmos: React.FC<{rays?: boolean; warm?: number}> = ({rays = true, warm = 0.0}) => (
	<g pointerEvents="none">
		{rays && (
			<g style={{mixBlendMode: 'screen'}} opacity={0.28} filter="url(#s-blur14)">
				<polygon points="190,420 520,420 880,1560 420,1560" fill="url(#s-ray)" />
			</g>
		)}
		{warm > 0 && <rect width={W} height={H} fill="#FF9A3C" opacity={warm} style={{mixBlendMode: 'soft-light'}} />}
		<rect width={W} height={H} fill="url(#s-vig)" />
		<rect width={W} height={H} filter="url(#s-grain)" opacity={0.12} style={{mixBlendMode: 'multiply'}} />
	</g>
);

/* ─────────────── части комнаты ─────────────── */

type Room = {wall: string; side: string; ceiling: string; floor: string; floorLine: string; baseboard: string; panel?: string};

const FAR = 4;
const SHELL = (c: Room, floorKind: 'tiles' | 'planks' | 'carpet') => {
	const TL: Pt = [BACK.l, BACK.t];
	const TR: Pt = [BACK.r, BACK.t];
	const BL: Pt = [BACK.l, BACK.b];
	const BR: Pt = [BACK.r, BACK.b];
	const ks = [1];
	while (floorY(ks[ks.length - 1]) < H + 300) ks.push(ks[ks.length - 1] * 1.14);
	const cols = 8;
	const span = BACK.r - BACK.l;
	return (
		<g>
			<rect width={W} height={H} fill={c.ceiling} />
			<polygon points={poly([TL, TR, ext(TR, FAR), ext(TL, FAR)])} fill={c.ceiling} />
			<polygon points={poly([TL, BL, ext(BL, FAR), ext(TL, FAR)])} fill={c.side} />
			<polygon points={poly([TR, BR, ext(BR, FAR), ext(TR, FAR)])} fill={c.side} />
			<polygon points={poly([TL, BL, ext(BL, FAR), ext(TL, FAR)])} fill="url(#s-wall-grad)" />
			<rect x={BACK.l} y={BACK.t} width={span} height={BACK.b - BACK.t} fill={c.wall} />
			<rect x={BACK.l} y={BACK.t} width={span} height={BACK.b - BACK.t} fill="url(#s-wall-grad)" opacity={0.6} />
			{/* пол */}
			<defs>
				<clipPath id="o-floor">
					<polygon points={poly([BL, BR, ext(BR, FAR), ext(BL, FAR)])} />
				</clipPath>
				<linearGradient id="o-floor-g" x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="#000" stopOpacity="0.28" />
					<stop offset="0.3" stopColor="#000" stopOpacity="0.02" />
					<stop offset="1" stopColor="#000" stopOpacity="0.2" />
				</linearGradient>
			</defs>
			<polygon points={poly([BL, BR, ext(BR, FAR), ext(BL, FAR)])} fill={c.floor} />
			<g clipPath="url(#o-floor)">
				{floorKind === 'planks' &&
					Array.from({length: cols * 3 + 1}).map((_, i) => {
						const x = BACK.l - span + (span * i) / cols;
						const a = ext([x, BACK.b], 1);
						const b = ext([x, BACK.b], FAR);
						return <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c.floorLine} strokeWidth={3} opacity={0.7} />;
					})}
				{floorKind === 'tiles' &&
					Array.from({length: cols * 3 + 1}).map((_, i) => {
						const x = BACK.l - span + (span * i) / cols;
						const a = ext([x, BACK.b], 1);
						const b = ext([x, BACK.b], FAR);
						return <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c.floorLine} strokeWidth={2} opacity={0.55} />;
					})}
				{floorKind !== 'planks' &&
					ks.map((k, i) => <line key={i} x1={0} y1={floorY(k)} x2={W} y2={floorY(k)} stroke={c.floorLine} strokeWidth={2} opacity={0.5} />)}
				{floorKind === 'planks' &&
					ks.map((k, i) => (i % 2 ? <line key={i} x1={0} y1={floorY(k)} x2={W} y2={floorY(k)} stroke={c.floorLine} strokeWidth={2} opacity={0.35} /> : null))}
				{floorKind === 'carpet' &&
					Array.from({length: 40}).map((_, i) => <circle key={i} cx={rnd(i) * W} cy={1200 + rnd(i + 99) * 720} r={3 + rnd(i + 7) * 4} fill="#000" opacity={0.06} />)}
				<rect x={0} y={BACK.b} width={W} height={H - BACK.b} fill="url(#o-floor-g)" />
			</g>
			<g style={{mixBlendMode: 'screen'}} filter="url(#s-blur14)">
				<ellipse cx={420} cy={1330} rx={280} ry={70} fill="#FFE2A8" opacity={0.16} />
				<ellipse cx={720} cy={1560} rx={330} ry={90} fill="#FFE2A8" opacity={0.12} />
				<ellipse cx={300} cy={1760} rx={300} ry={90} fill="#BFD8FF" opacity={0.1} />
			</g>
			{/* плинтус */}
			<rect x={BACK.l} y={BACK.b - 22} width={span} height={22} fill={c.baseboard} />
			<line x1={BACK.l} y1={BACK.b - 22} x2={BACK.r} y2={BACK.b - 22} stroke="#000" strokeOpacity={0.25} strokeWidth={2} />
			<polygon points={poly([BL, ext(BL, FAR), ext([BL[0], BL[1] - 22], FAR), [BL[0], BL[1] - 22]])} fill={c.baseboard} />
			<polygon points={poly([BR, ext(BR, FAR), ext([BR[0], BR[1] - 22], FAR), [BR[0], BR[1] - 22]])} fill={c.baseboard} />
		</g>
	);
};

type RoomX = Room & {side: string};

/** Потолочные светильники-панели в перспективе. */
const CeilingPanels: React.FC<{cols?: number; color?: string}> = ({cols = 3, color = '#FFF7E2'}) => {
	const out: React.ReactNode[] = [];
	const span = BACK.r - BACK.l;
	for (let j = 0; j < 3; j++) {
		const k0 = 1 + j * 0.9 + 0.1;
		const k1 = k0 + 0.55;
		for (let i = 0; i < cols; i++) {
			const x0 = BACK.l + 40 + (span * i) / cols;
			const x1 = x0 + span / cols - 80;
			const pts: Pt[] = [ext([x0, BACK.t], k0), ext([x1, BACK.t], k0), ext([x1, BACK.t], k1), ext([x0, BACK.t], k1)];
			out.push(
				<g key={`${j}-${i}`}>
					<polygon points={poly(pts)} fill={color} stroke="#fff" strokeWidth={4} />
					<ellipse cx={(pts[0][0] + pts[1][0]) / 2} cy={(pts[0][1] + pts[2][1]) / 2 + 40} rx={(pts[1][0] - pts[0][0]) * 0.6} ry={46} fill="url(#s-glow)" opacity={0.5} />
				</g>,
			);
		}
	}
	return <g>{out}</g>;
};

/** Окно в ночной город со снегом. */
export const NightWindow: React.FC<{x: number; y: number; w: number; h: number; seed?: number; bokeh?: boolean}> = ({x, y, w, h, seed = 1, bokeh = true}) => {
	const id = `win-${x}-${y}`;
	const buildings = Array.from({length: 9}).map((_, i) => {
		const bw = w / 9 + rnd(i + seed) * 20;
		const bh = h * (0.25 + rnd(i + seed * 3) * 0.45);
		return {x: x + (w / 9) * i - 6, w: bw, h: bh};
	});
	return (
		<g>
			<defs>
				<clipPath id={id}>
					<rect x={x} y={y} width={w} height={h} rx={6} />
				</clipPath>
			</defs>
			<rect x={x - 20} y={y - 20} width={w + 40} height={h + 40} rx={14} fill="#F4F1EA" stroke={INK} strokeWidth={6} />
			<g clipPath={`url(#${id})`}>
				<rect x={x} y={y} width={w} height={h} fill="url(#s-sky)" />
				{Array.from({length: 22}).map((_, i) => (
					<circle key={i} cx={x + rnd(i + seed) * w} cy={y + rnd(i + seed + 40) * h * 0.5} r={1 + rnd(i) * 1.6} fill="#fff" opacity={0.7} />
				))}
				{buildings.map((b, i) => (
					<g key={i}>
						<rect x={b.x} y={y + h - b.h} width={b.w} height={b.h} fill={i % 2 ? '#1D2146' : '#262B58'} />
						{Array.from({length: Math.floor((b.h / 26) * (b.w / 22))}).map((_, k) => {
							const cols = Math.max(1, Math.floor(b.w / 22));
							const r = Math.floor(k / cols);
							const cc = k % cols;
							return rnd(k + i * 31 + seed) > 0.5 ? <rect key={k} x={b.x + 6 + cc * 22} y={y + h - b.h + 10 + r * 26} width={10} height={14} fill="#FFD98A" opacity={0.85} /> : null;
						})}
					</g>
				))}
				{bokeh &&
					Array.from({length: 10}).map((_, i) => (
						<circle key={`b${i}`} cx={x + rnd(i + seed * 5) * w} cy={y + h * (0.55 + rnd(i + 11) * 0.4)} r={10 + rnd(i + 3) * 16} fill={i % 2 ? '#FFB86B' : '#7FB8FF'} opacity={0.3} filter="url(#s-blur6)" />
					))}
				{Array.from({length: 28}).map((_, i) => (
					<circle key={`s${i}`} cx={x + rnd(i + seed * 9) * w} cy={y + rnd(i + 70) * h} r={2 + rnd(i + 5) * 3} fill="#fff" opacity={0.8} />
				))}
				<rect x={x} y={y} width={w} height={h} fill="url(#s-glass)" />
			</g>
			<line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y + h} stroke="#F4F1EA" strokeWidth={10} />
			<line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y + h} stroke={INK} strokeWidth={3} />
			<rect x={x} y={y} width={w} height={h} rx={6} fill="none" stroke={INK} strokeWidth={6} />
			<rect x={x - 30} y={y + h + 14} width={w + 60} height={22} rx={6} fill="#E9E4D8" stroke={INK} strokeWidth={5} />
		</g>
	);
};

/** Гирлянда: провод с лампочками (чуть дешёвая, провисает). */
const Garland: React.FC<{x1: number; x2: number; y: number; sag?: number; colors?: string[]; off?: number[]}> = ({x1, x2, y, sag = 40, colors = ['#E4572E', '#F2C14E', '#6EC3F2', '#7BCB8A'], off = []}) => {
	const n = Math.max(6, Math.round((x2 - x1) / 46));
	const pt = (t: number) => ({x: x1 + (x2 - x1) * t, y: y + Math.sin(t * Math.PI) * sag});
	return (
		<g>
			<path d={`M${x1},${y} Q${(x1 + x2) / 2},${y + sag * 2} ${x2},${y}`} stroke="#1D3A26" strokeWidth={4} fill="none" />
			{Array.from({length: n}).map((_, i) => {
				const t = (i + 0.5) / n;
				const p = pt(t);
				const dead = off.includes(i);
				const col = dead ? '#6D6A62' : colors[i % colors.length];
				return (
					<g key={i}>
						{!dead && <circle cx={p.x} cy={p.y + 14} r={20} fill={col} opacity={0.28} filter="url(#s-blur6)" />}
						<path d={`M${p.x - 5},${p.y} h10 l-2,8 h-6 Z`} fill="#2C2C2C" />
						<ellipse cx={p.x} cy={p.y + 16} rx={7} ry={10} fill={col} stroke={INK} strokeWidth={2.5} />
					</g>
				);
			})}
		</g>
	);
};

/** Ёлка с игрушками. mess — степень разорённости (0…1). */
export const Tree: React.FC<{x: number; y: number; s?: number; mess?: number}> = ({x, y, s = 1, mess = 0}) => (
	<g transform={`translate(${x} ${y}) scale(${s})`}>
		<ellipse cx={0} cy={6} rx={120} ry={20} fill="#000" opacity={0.3} filter="url(#s-blur6)" />
		<rect x={-18} y={-30} width={36} height={34} fill="#6B4A32" stroke={INK} strokeWidth={5} />
		{[
			{y: -30, w: 250, h: 150, c: '#2F7A4F'},
			{y: -140, w: 200, h: 140, c: '#37895A'},
			{y: -240, w: 150, h: 130, c: '#3F9A66'},
		].map((t, i) => (
			<g key={i}>
				<path d={`M${-t.w / 2},${t.y} L0,${t.y - t.h} L${t.w / 2},${t.y} Q0,${t.y + 22} ${-t.w / 2},${t.y} Z`} fill={t.c} stroke={INK} strokeWidth={6} strokeLinejoin="round" />
				<path d={`M${-t.w / 2 + 14},${t.y - 4} L-6,${t.y - t.h + 14} L-14,${t.y - t.h * 0.5} Z`} fill="#fff" opacity={0.14} />
				<path d={`M${t.w / 2 - 10},${t.y - 2} L10,${t.y - t.h + 20} L${t.w * 0.28},${t.y - t.h * 0.3} Z`} fill="#000" opacity={0.18} />
			</g>
		))}
		<path d={`M0,${-380} l12,28 l30,2 l-24,18 l8,30 l-26,-16 l-26,16 l8,-30 l-24,-18 l30,-2 Z`} fill="#F2C14E" stroke={INK} strokeWidth={4} strokeLinejoin="round" transform="translate(0 6) scale(0.8)" />
		{[
			[-60, -70, '#E4572E'],
			[40, -90, '#F2C14E'],
			[-20, -170, '#6EC3F2'],
			[60, -200, '#E4572E'],
			[-50, -230, '#F2C14E'],
			[12, -290, '#6EC3F2'],
			[-90, -40, '#F2C14E'],
			[95, -50, '#6EC3F2'],
		]
			.filter((_, i) => i / 8 >= mess * 0.7)
			.map(([bx, by, col], i) => (
				<g key={i}>
					<circle cx={bx as number} cy={by as number} r={13} fill={col as string} stroke={INK} strokeWidth={3.5} />
					<circle cx={(bx as number) - 4} cy={(by as number) - 4} r={4} fill="#fff" opacity={0.8} />
				</g>
			))}
		<path d={`M-96,-60 Q-30,-110 70,-80 M-70,-170 Q0,-200 62,-170 M-44,-250 Q4,-270 40,-246`} stroke="#F2C14E" strokeWidth={6} fill="none" opacity={mess > 0.5 ? 0.5 : 0.95} strokeDasharray={mess > 0.5 ? '14 20' : undefined} />
		{mess > 0.5 && (
			<g>
				<path d={`M60,-90 Q120,-40 150,-6`} stroke="#C0C0C8" strokeWidth={8} fill="none" strokeLinecap="round" />
				<path d={`M-80,-130 Q-150,-70 -170,-8`} stroke="#E4572E" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.8} />
			</g>
		)}
	</g>
);

export const Gift: React.FC<{x: number; y: number; w?: number; h?: number; c?: string; r?: string; open?: boolean}> = ({x, y, w = 90, h = 76, c = '#E4572E', r = '#F2C14E', open = false}) => (
	<g transform={`translate(${x} ${y})`}>
		<ellipse cx={0} cy={4} rx={w * 0.62} ry={9} fill="#000" opacity={0.22} filter="url(#s-blur6)" />
		<rect x={-w / 2} y={-h} width={w} height={h} rx={6} fill={c} stroke={INK} strokeWidth={5} />
		<rect x={-w / 2} y={-h} width={w} height={h} rx={6} fill="url(#o-body-shade)" />
		<rect x={-8} y={-h} width={16} height={h} fill={r} />
		<rect x={-w / 2 - 6} y={-h - 16} width={w + 12} height={18} rx={5} fill={c} stroke={INK} strokeWidth={5} transform={open ? `rotate(-24 ${w / 2} ${-h})` : undefined} />
		{!open && (
			<>
				<path d={`M0,${-h - 16} q-26,-30 -30,-4 q10,12 30,4 q20,8 30,-4 q-4,-26 -30,4`} fill={r} stroke={INK} strokeWidth={3.5} />
			</>
		)}
	</g>
);

const Plant: React.FC<{x: number; y: number; s?: number}> = ({x, y, s = 1}) => (
	<g transform={`translate(${x} ${y}) scale(${s})`}>
		<ellipse cx={0} cy={4} rx={50} ry={10} fill="#000" opacity={0.25} filter="url(#s-blur6)" />
		<path d="M-34,-70 L34,-70 L26,0 L-26,0 Z" fill="#C0724A" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
		{[-46, -20, 6, 30].map((a, i) => (
			<path key={i} d={`M0,-70 Q${a * 1.6},-150 ${a * 2.2},-${190 - i * 14} Q${a * 0.4},-130 0,-70`} fill={i % 2 ? '#3F8F5A' : '#2F7A4F'} stroke={INK} strokeWidth={4} />
		))}
	</g>
);

const Clock: React.FC<{x: number; y: number; r?: number; t?: [number, number]}> = ({x, y, r = 44, t = [10, 8]}) => (
	<g>
		<circle cx={x} cy={y} r={r} fill="#fff" stroke={INK} strokeWidth={6} />
		<line x1={x} y1={y} x2={x + Math.sin((t[0] / 12) * Math.PI * 2) * r * 0.5} y2={y - Math.cos((t[0] / 12) * Math.PI * 2) * r * 0.5} stroke={INK} strokeWidth={5} strokeLinecap="round" />
		<line x1={x} y1={y} x2={x + Math.sin((t[1] / 12) * Math.PI * 2) * r * 0.75} y2={y - Math.cos((t[1] / 12) * Math.PI * 2) * r * 0.75} stroke={INK} strokeWidth={4} strokeLinecap="round" />
	</g>
);

export const Monitor: React.FC<{x: number; y: number; w: number; h: number; screen?: React.ReactNode; glow?: string; stand?: boolean}> = ({x, y, w, h, screen, glow = '#7FB8FF', stand = true}) => (
	<g>
		<ellipse cx={x + w / 2} cy={y + h / 2} rx={w * 0.8} ry={h * 0.8} fill={glow} opacity={0.18} filter="url(#s-blur14)" />
		{stand && <path d={`M${x + w / 2 - 14},${y + h} L${x + w / 2 + 14},${y + h} L${x + w / 2 + 30},${y + h + 40} L${x + w / 2 - 30},${y + h + 40} Z`} fill="#3A3D45" stroke={INK} strokeWidth={4} />}
		<rect x={x} y={y} width={w} height={h} rx={10} fill="#1C1E24" stroke={INK} strokeWidth={5} />
		<rect x={x + 8} y={y + 8} width={w - 16} height={h - 16} rx={4} fill="#EEF3F8" />
		{screen}
		<rect x={x + 8} y={y + 8} width={w - 16} height={h - 16} rx={4} fill="url(#s-glass)" />
	</g>
);

/** Заставка «Блоккера» на мониторе (иконка + заголовок игры). */
export const BlokkerScreen: React.FC<{x: number; y: number; w: number; h: number; title?: string}> = ({x, y, w, h, title = 'Новогодняя игра отдела'}) => (
	<g>
		<rect x={x + 8} y={y + 8} width={w - 16} height={h - 16} rx={4} fill="#FBFAF7" />
		<g transform={`translate(${x + w / 2 - 22} ${y + h * 0.18}) scale(0.69)`}>
			<rect width={64} height={64} rx={14} fill="#E4572E" />
			<rect x={12} y={12} width={18} height={18} rx={5} fill="#fff" />
			<rect x={34} y={12} width={18} height={18} rx={9} fill="#F2C14E" />
			<rect x={12} y={34} width={40} height={18} rx={5} fill="#fff" fillOpacity={0.85} />
		</g>
		<text x={x + w / 2} y={y + h * 0.58} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={Math.max(14, w * 0.075)} fill={INK} letterSpacing="-1">
			{title}
		</text>
		<rect x={x + w * 0.3} y={y + h * 0.7} width={w * 0.4} height={h * 0.12} rx={h * 0.06} fill="#E4572E" />
	</g>
);

const Desk: React.FC<{x: number; y: number; w: number; k?: number; mon?: boolean; mug?: boolean; screen?: React.ReactNode}> = ({x, y, w, k = 1, mon = true, mug = true, screen}) => (
	<g transform={`translate(${x} ${y}) scale(${k})`}>
		<ellipse cx={0} cy={4} rx={w * 0.6} ry={14} fill="#000" opacity={0.2} filter="url(#s-blur6)" />
		<rect x={-w / 2} y={-130} width={w} height={22} rx={5} fill="#D9C3A0" stroke={INK} strokeWidth={5} />
		<rect x={-w / 2} y={-130} width={w} height={22} rx={5} fill="url(#o-body-shade)" />
		<rect x={-w / 2 + 14} y={-108} width={14} height={108} fill="#8A8F98" stroke={INK} strokeWidth={4} />
		<rect x={w / 2 - 28} y={-108} width={14} height={108} fill="#8A8F98" stroke={INK} strokeWidth={4} />
		<rect x={-w / 2 + 40} y={-108} width={w - 80} height={44} fill="#B8A07C" stroke={INK} strokeWidth={4} />
		{mon && <Monitor x={-60} y={-250} w={120} h={90} stand screen={screen} />}
		{mon && <rect x={-50} y={-136} width={100} height={8} rx={3} fill="#2C2F36" />}
		{mug && (
			<g transform="translate(70 -150)">
				<rect x={-12} y={-22} width={24} height={26} rx={4} fill="#fff" stroke={INK} strokeWidth={3.5} />
				<path d="M12,-14 q10,2 8,10 q-2,4 -8,3" stroke={INK} strokeWidth={3.5} fill="none" />
			</g>
		)}
	</g>
);

export const Chair: React.FC<{x: number; y: number; k?: number; c?: string; flip?: boolean}> = ({x, y, k = 1, c = '#3B3F4A'}) => (
	<g transform={`translate(${x} ${y}) scale(${k})`}>
		<ellipse cx={0} cy={4} rx={60} ry={12} fill="#000" opacity={0.2} filter="url(#s-blur6)" />
		<rect x={-8} y={-70} width={16} height={70} fill="#2A2C33" stroke={INK} strokeWidth={4} />
		<path d="M-50,0 L50,0 M0,0 L-40,12 M0,0 L40,12" stroke={INK} strokeWidth={8} strokeLinecap="round" />
		<rect x={-52} y={-96} width={104} height={32} rx={14} fill={c} stroke={INK} strokeWidth={5} />
		<rect x={-46} y={-250} width={92} height={150} rx={22} fill={c} stroke={INK} strokeWidth={5} />
		<rect x={-46} y={-250} width={92} height={150} rx={22} fill="url(#o-body-shade)" />
	</g>
);

const Frame: React.FC<{x: number; y: number; w: number; h: number; c?: string}> = ({x, y, w, h, c = '#E4572E'}) => (
	<g>
		<rect x={x + 6} y={y + 8} width={w} height={h} fill="#000" opacity={0.2} filter="url(#s-blur6)" />
		<rect x={x} y={y} width={w} height={h} fill="#F7F4EC" stroke={INK} strokeWidth={5} />
		<rect x={x + 10} y={y + 10} width={w - 20} height={h - 20} fill={c} opacity={0.85} />
		<circle cx={x + w * 0.5} cy={y + h * 0.5} r={Math.min(w, h) * 0.16} fill="#fff" opacity={0.85} />
	</g>
);

const Sign: React.FC<{x: number; y: number; w: number; h: number; text: string; fs?: number; c?: string; rot?: number; fg?: string}> = ({x, y, w, h, text, fs = 28, c = '#FBFAF7', rot = 0, fg = INK}) => (
	<g transform={`rotate(${rot} ${x + w / 2} ${y + h / 2})`}>
		<rect x={x + 4} y={y + 6} width={w} height={h} rx={6} fill="#000" opacity={0.2} filter="url(#s-blur6)" />
		<rect x={x} y={y} width={w} height={h} rx={6} fill={c} stroke={INK} strokeWidth={4} />
		<text x={x + w / 2} y={y + h / 2 + fs * 0.35} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={fs} fill={fg} letterSpacing="-1">
			{text}
		</text>
	</g>
);

const Sticky: React.FC<{x: number; y: number; c?: string; rot?: number; text?: string}> = ({x, y, c = '#F9E27A', rot = 0, text}) => (
	<g transform={`rotate(${rot} ${x} ${y})`}>
		<rect x={x} y={y} width={44} height={44} fill={c} stroke="#000" strokeOpacity={0.25} strokeWidth={2} />
		{text && (
			<text x={x + 22} y={y + 27} textAnchor="middle" fontFamily="Inter" fontWeight={800} fontSize={12} fill={INK}>
				{text}
			</text>
		)}
	</g>
);

/* ─────────────── 1. Общий офис ─────────────── */
const OFFICE: Room = {wall: '#DDE3E8', side: '#C9D1D8', ceiling: '#EFF2F4', floor: '#8A93A0', floorLine: '#767F8C', baseboard: '#AEB6BF'};

export const OpenOffice: React.FC<{mess?: number}> = ({mess = 0}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(OFFICE as RoomX, 'tiles')}
			<CeilingPanels />
			{/* стена: панели и полоса-акцент */}
			<rect x={BACK.l} y={BACK.t + 500} width={BACK.r - BACK.l} height={8} fill="#C0C8D0" />
			<rect x={BACK.l} y={BACK.t + 508} width={BACK.r - BACK.l} height={BACK.b - BACK.t - 530} fill="#CED5DC" />
			<NightWindow x={190} y={400} w={330} h={420} seed={2} />
			<Clock x={720} y={430} />
			{/* общий монитор с Блоккером */}
			<Monitor x={620} y={520} w={250} h={160} glow="#FFB86B" screen={<BlokkerScreen x={620} y={520} w={250} h={160} />} />
			<Sign x={640} y={760} w={210} h={60} text="КАК СТАТЬ ЛИДЕРОМ" fs={19} c="#F7F4EC" />
			<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={44} off={mess > 0.5 ? [3, 4, 9] : []} />
			<Frame x={560} y={880} w={110} h={80} c="#7FA2C4" />
			<Sign x={700} y={900} w={150} h={52} text="ЗАДАЧИ" fs={24} c="#FBFAF7" rot={-1.5} />
			{/* столы по бокам в перспективе */}
			<Desk x={290} y={floorY(1.2)} w={300} k={1.1} screen={<g><rect x={-52} y={-242} width={104} height={14} fill="#CFE0F5" /><rect x={-52} y={-222} width={70} height={8} fill="#B7C4D2" /></g>} />
			<Desk x={800} y={floorY(1.2)} w={300} k={1.1} />
			<Chair x={290} y={floorY(1.5)} k={0.95} c="#4A5060" />
			<Plant x={BACK.l + 40} y={floorY(1.05)} s={0.9} />
			<Tree x={880} y={floorY(1.12)} s={0.55} mess={mess} />
			<Gift x={790} y={floorY(1.12)} c="#E4572E" r="#F2C14E" />
			<Gift x={960} y={floorY(1.14)} w={70} h={60} c="#3C5A9A" r="#fff" open={mess > 0.4} />
			{/* кофейный уголок */}
			<g transform={`translate(560 ${floorY(1.1) - 4})`}>
				<rect x={-60} y={-140} width={120} height={140} rx={8} fill="#E9ECEF" stroke={INK} strokeWidth={5} />
				<rect x={-44} y={-116} width={88} height={26} rx={4} fill="#6EC3F2" opacity={0.7} />
				<circle cx={0} cy={-60} r={10} fill="#C23D17" />
			</g>
		</g>
		<Atmos warm={0.06} />
	</g>
);

/* ─────────────── 2. Переговорная ─────────────── */
const MEET: Room = {wall: '#CFC9BF', side: '#B9B2A6', ceiling: '#E6E3DC', floor: '#6C5A4B', floorLine: '#4D3F34', baseboard: '#8B7B6C'};

/** Положение экрана большого монитора переговорной (внутренняя область экрана 384×234). */
export const MEETING_SCREEN = {x: 478, y: BACK.t + 48, w: 384, h: 234};

/** overlay рисуется поверх монитора без размытия (живой экран Блоккера). */
export const MeetingRoom: React.FC<{mess?: number; overlay?: React.ReactNode}> = ({mess = 0, overlay}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(MEET as RoomX, 'planks')}
			<CeilingPanels cols={2} color="#FFF3D6" />
			{/* деревянные панели на стене */}
			{Array.from({length: 9}).map((_, i) => (
				<rect key={i} x={BACK.l + 4 + i * 86} y={BACK.t + 360} width={78} height={BACK.b - BACK.t - 360 - 24} fill={i % 2 ? '#A88862' : '#B3926B'} stroke="#000" strokeOpacity={0.25} strokeWidth={2} />
			))}
			<rect x={BACK.l} y={BACK.t + 350} width={BACK.r - BACK.l} height={14} fill="#7C6446" />
			{/* стеклянная стена с жалюзи */}
			<g>
				<rect x={BACK.l + 30} y={BACK.t + 34} width={270} height={300} fill="#BFD2DD" stroke={INK} strokeWidth={6} />
				{Array.from({length: 14}).map((_, i) => (
					<line key={i} x1={BACK.l + 30} y1={BACK.t + 50 + i * 20} x2={BACK.l + 300} y2={BACK.t + 50 + i * 20} stroke="#8AA0AE" strokeWidth={5} />
				))}
				<rect x={BACK.l + 30} y={BACK.t + 34} width={270} height={300} fill="url(#s-glass)" />
			</g>
			{/* большой монитор */}
			<Monitor x={470} y={BACK.t + 40} w={400} h={250} glow="#FFB86B" screen={<BlokkerScreen x={470} y={BACK.t + 40} w={400} h={250} />} />
			<Clock x={BACK.l + 170} y={BACK.t - 0} r={0} />
			<Sign x={510} y={BACK.t + 330} w={320} h={50} text="ПЕРЕГОВОРНАЯ №2" fs={22} c="#F3EFE7" />
			<Garland x1={470} x2={870} y={BACK.t + 18} sag={22} colors={['#E4572E', '#F2C14E']} />
			<Tree x={BACK.r - 20} y={floorY(1.08)} s={0.5} mess={mess} />
		</g>
		{overlay && (
			<g transform={`translate(${MEETING_SCREEN.x} ${MEETING_SCREEN.y})`}>
				<clipPath id="o-meet-screen">
					<rect width={MEETING_SCREEN.w} height={MEETING_SCREEN.h} rx={4} />
				</clipPath>
				<g clipPath="url(#o-meet-screen)">{overlay}</g>
			</g>
		)}
		<Atmos warm={0.04} />
	</g>
);

/* ─────────────── 2б. Переговорная: две стороны стола ─────────────── */
export const MEET_SEATS = [130, 335, 540, 745, 950];
export const MEET_SEAT_Y = 1590;
export const MEET_SCALE = 0.88;
/** Экран на стене стороны Б: поверх него в эпизоде рисуется живой интерфейс. */
export const SCREEN_B = {x: 470, y: 380, w: 400, h: 250};

export const MeetingSideBG: React.FC<{side: 'A' | 'B'}> = ({side}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL((side === 'A' ? {...MEET, wall: '#D6D0C4'} : MEET) as RoomX, 'planks')}
			<CeilingPanels cols={2} color="#FFF3D6" />
			{side === 'A' ? (
				<g>
					{/* стеклянная перегородка с жалюзи и дверь в офис */}
					<rect x={BACK.l + 20} y={BACK.t + 40} width={420} height={BACK.b - BACK.t - 70} fill="#BFD2DD" stroke={INK} strokeWidth={6} />
					{Array.from({length: 26}).map((_, i) => (
						<line key={i} x1={BACK.l + 20} y1={BACK.t + 58 + i * 22} x2={BACK.l + 440} y2={BACK.t + 58 + i * 22} stroke="#8AA0AE" strokeWidth={6} />
					))}
					<rect x={BACK.l + 20} y={BACK.t + 40} width={420} height={BACK.b - BACK.t - 70} fill="url(#s-glass)" />
					<line x1={BACK.l + 230} y1={BACK.t + 40} x2={BACK.l + 230} y2={BACK.b - 30} stroke={INK} strokeWidth={6} />
					<rect x={620} y={BACK.t + 120} width={230} height={BACK.b - BACK.t - 150} rx={6} fill="#A88862" stroke={INK} strokeWidth={6} />
					<rect x={650} y={BACK.t + 160} width={170} height={150} fill="#BFD2DD" stroke={INK} strokeWidth={5} />
					<circle cx={820} cy={760} r={10} fill="#D9D9DE" stroke={INK} strokeWidth={3} />
					<Sign x={650} y={BACK.t + 62} w={170} h={44} text="ВЫХОД" fs={24} c="#2E7D5B" fg="#fff" />
					<Clock x={540} y={BACK.t + 20} r={0} />
					<g transform="translate(960 1180)"><Plant x={0} y={0} s={0.9} /></g>
					<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 12} sag={26} colors={['#E4572E', '#F2C14E', '#6EC3F2']} />
				</g>
			) : (
				<g>
					{Array.from({length: 9}).map((_, i) => (
						<rect key={i} x={BACK.l + 4 + i * 86} y={BACK.t + 330} width={78} height={BACK.b - BACK.t - 354} fill={i % 2 ? '#A88862' : '#B3926B'} stroke="#000" strokeOpacity={0.25} strokeWidth={2} />
					))}
					<rect x={BACK.l} y={BACK.t + 322} width={BACK.r - BACK.l} height={14} fill="#7C6446" />
					<Monitor x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} glow="#FFB86B" screen={<BlokkerScreen x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} />} />
					<Garland x1={SCREEN_B.x} x2={SCREEN_B.x + SCREEN_B.w} y={SCREEN_B.y - 18} sag={22} colors={['#E4572E', '#F2C14E']} />
					<Sign x={SCREEN_B.x + 40} y={SCREEN_B.y + SCREEN_B.h + 50} w={320} h={48} text="ПЕРЕГОВОРНАЯ №2" fs={22} c="#F3EFE7" />
					<Tree x={260} y={BACK.b - 6} s={0.62} />
					<Gift x={190} y={BACK.b - 4} w={60} h={50} c="#E4572E" r="#F2C14E" />
					<Frame x={BACK.l + 10} y={BACK.t + 40} w={110} h={150} c="#8E94B0" />
					<Sign x={BACK.l + 10} y={BACK.t + 210} w={120} h={44} text="ЗАДАЧИ" fs={20} c="#FBFAF7" rot={-2} />
				</g>
			)}
			{/* стулья сидящих */}
			{MEET_SEATS.map((x, i) => (
				<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57', '#2F333D'][i % 3]} />
			))}
		</g>
		<Atmos rays={false} warm={0.04} />
	</g>
);

/** Стол спереди для сторон А/Б: поверх сидящих героев. */
export const MeetingTableFront: React.FC = () => (
	<g>
		<polygon points={poly([[90, 1530], [990, 1530], [1090, 1640], [-10, 1640]])} fill="#9A7650" stroke={INK} strokeWidth={8} />
		<polygon points={poly([[90, 1530], [990, 1530], [1090, 1640], [-10, 1640]])} fill="url(#s-glass)" opacity={0.9} />
		<rect x={-10} y={1640} width={1100} height={64} fill="#6B4E32" stroke={INK} strokeWidth={8} />
		<rect x={-10} y={1640} width={1100} height={64} fill="url(#o-body-bottom)" />
		<ellipse cx={540} cy={1570} rx={380} ry={20} fill="#fff" opacity={0.16} filter="url(#s-blur14)" />
	</g>
);

/** Стол переговорной: рисуется ПОСЛЕ сидящих героев, закрывает их нижнюю часть. */
export const MeetingTable: React.FC = () => (
	<g>
		<polygon points={poly([[100, 1400], [980, 1400], [1080, 1540], [0, 1540]])} fill="#9A7650" stroke={INK} strokeWidth={8} />
		<polygon points={poly([[100, 1400], [980, 1400], [1080, 1540], [0, 1540]])} fill="url(#s-glass)" opacity={0.9} />
		<rect x={0} y={1540} width={1080} height={70} fill="#6B4E32" stroke={INK} strokeWidth={8} />
		<rect x={0} y={1540} width={1080} height={70} fill="url(#o-body-bottom)" />
		<ellipse cx={540} cy={1455} rx={360} ry={22} fill="#fff" opacity={0.18} filter="url(#s-blur14)" />
		{/* ноутбук Артёма, стаканы, бумаги */}
		<g transform="translate(540 1470)">
			<path d="M-70,0 L70,0 L56,-60 L-56,-60 Z" fill="#2B2E36" stroke={INK} strokeWidth={5} />
			<rect x={-48} y={-52} width={96} height={42} fill="#EEF3F8" />
			<rect x={-70} y={0} width={140} height={10} rx={3} fill="#8A8F98" stroke={INK} strokeWidth={4} />
		</g>
		<g transform="translate(180 1480)">
			<path d="M-14,-40 L14,-40 L10,0 L-10,0 Z" fill="#fff" stroke={INK} strokeWidth={4} />
		</g>
		<rect x={760} y={1460} width={110} height={26} fill="#fff" stroke={INK} strokeWidth={3} transform="rotate(-4 760 1460)" />
	</g>
);

/* ─────────────── 3. Рабочее место Саши ─────────────── */
const SASHA: Room = {wall: '#2A2E3A', side: '#20232D', ceiling: '#1A1C25', floor: '#2C2F3A', floorLine: '#242632', baseboard: '#171922'};

const CodeLines: React.FC<{x: number; y: number; w: number; h: number; seed?: number}> = ({x, y, w, h, seed = 1}) => (
	<g>
		<rect x={x + 8} y={y + 8} width={w - 16} height={h - 16} fill="#12151C" />
		{Array.from({length: Math.floor((h - 30) / 14)}).map((_, i) => (
			<rect key={i} x={x + 18 + rnd(i + seed) * 20} y={y + 18 + i * 14} width={20 + rnd(i * 3 + seed) * (w - 90)} height={6} rx={3} fill={['#6EC3F2', '#7BCB8A', '#F2C14E', '#E4572E', '#B8A4E8'][i % 5]} opacity={0.85} />
		))}
	</g>
);

export const SashaDesk: React.FC = () => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(SASHA as RoomX, 'carpet')}
			{/* стойка с серверами */}
			<g transform="translate(870 0)">
				<rect x={-70} y={BACK.t + 120} width={140} height={BACK.b - BACK.t - 140} fill="#14161D" stroke={INK} strokeWidth={5} />
				{Array.from({length: 10}).map((_, i) => (
					<g key={i}>
						<rect x={-60} y={BACK.t + 136 + i * 70} width={120} height={56} fill="#242833" stroke="#000" strokeWidth={2} />
						<circle cx={-44} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i) > 0.6 ? '#E4572E' : '#7BCB8A'} />
						<circle cx={-28} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i + 9) > 0.5 ? '#7BCB8A' : '#F2C14E'} />
					</g>
				))}
				<ellipse cx={0} cy={BACK.t + 480} rx={160} ry={400} fill="url(#s-glow-blue)" opacity={0.25} filter="url(#s-blur14)" />
			</g>
			{/* карта-доска с записями */}
			<rect x={BACK.l + 10} y={BACK.t + 60} width={330} height={250} fill="#C9B28A" stroke={INK} strokeWidth={6} />
			{[
				[20, 20, '#F9E27A', 'НЕ БАГ'],
				[100, 40, '#F2A3C0', 'ДОСТУП'],
				[190, 24, '#9AD7A8', 'ЛОГИ'],
				[40, 120, '#8EC9F0', 'ПАРОЛЬ?'],
				[150, 130, '#F9E27A', 'БЭКАП'],
				[240, 110, '#F2A3C0', 'НОЛЬ'],
			].map(([sx, sy, col, t], i) => (
				<Sticky key={i} x={BACK.l + 10 + (sx as number)} y={BACK.t + 60 + (sy as number)} c={col as string} rot={(i % 3) * 3 - 3} text={t as string} />
			))}
			<path d={`M${BACK.l + 60},${BACK.t + 80} Q${BACK.l + 160},${BACK.t + 150} ${BACK.l + 262},${BACK.t + 170}`} stroke="#E4572E" strokeWidth={3} fill="none" />
			{/* стол в два монитора */}
			<g transform={`translate(440 ${floorY(1.25)})`}>
				<rect x={-340} y={-160} width={680} height={26} rx={6} fill="#3B3F4B" stroke={INK} strokeWidth={5} />
				<rect x={-320} y={-134} width={20} height={134} fill="#2A2D36" stroke={INK} strokeWidth={4} />
				<rect x={300} y={-134} width={20} height={134} fill="#2A2D36" stroke={INK} strokeWidth={4} />
				<Monitor x={-300} y={-420} w={290} h={230} glow="#7FB8FF" screen={<CodeLines x={-300} y={-420} w={290} h={230} seed={3} />} />
				<Monitor x={20} y={-420} w={290} h={230} glow="#FFB86B" screen={<BlokkerScreen x={20} y={-420} w={290} h={230} title="Панель администратора" />} />
				<rect x={-150} y={-186} width={300} height={26} rx={6} fill="#20232B" stroke={INK} strokeWidth={4} />
				{Array.from({length: 18}).map((_, i) => (
					<rect key={i} x={-140 + i * 16} y={-182} width={12} height={8} rx={2} fill="#4A4F5C" />
				))}
				<g transform="translate(260 -176)">
					<rect x={-14} y={-28} width={28} height={30} rx={5} fill="#E4572E" stroke={INK} strokeWidth={3.5} />
					<path d="M14,-20 q10,2 8,12 q-2,4 -8,3" stroke={INK} strokeWidth={3.5} fill="none" />
				</g>
				<g transform="translate(-250 -170)">
					<rect x={-22} y={-8} width={44} height={14} rx={7} fill="#20232B" stroke={INK} strokeWidth={3} />
				</g>
			</g>
			<Chair x={440} y={floorY(1.7)} k={1.1} c="#1F2230" />
			{/* кабели */}
			<path d={`M${BACK.l + 120},${BACK.b - 20} Q240,${BACK.b + 60} 380,${BACK.b + 14} T640,${BACK.b + 22}`} stroke="#111" strokeWidth={8} fill="none" />
		</g>
		<rect width={W} height={H} fill="#1B2A55" opacity={0.08} style={{mixBlendMode: 'multiply'}} />
		<Atmos rays={false} />
	</g>
);

/* ─────────────── 4. Кухня ─────────────── */
const KITCH: Room = {wall: '#E8E1D2', side: '#D5CCB9', ceiling: '#F1EEE6', floor: '#B7AA94', floorLine: '#9B8E78', baseboard: '#8D816F'};

export const OfficeKitchen: React.FC = () => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(KITCH as RoomX, 'tiles')}
			<CeilingPanels cols={2} />
			{/* плитка-фартук */}
			{Array.from({length: 11 * 5}).map((_, i) => {
				const cx = i % 11;
				const r = Math.floor(i / 11);
				return <rect key={i} x={BACK.l + 10 + cx * 70} y={BACK.t + 520 + r * 52} width={66} height={48} fill={(cx + r) % 2 ? '#F4F1E8' : '#E8E4D8'} stroke="#000" strokeOpacity={0.12} strokeWidth={2} />;
			})}
			{/* верхние шкафы */}
			<rect x={BACK.l + 10} y={BACK.t + 20} width={380} height={300} fill="#8FA7B8" stroke={INK} strokeWidth={6} />
			<line x1={BACK.l + 200} y1={BACK.t + 20} x2={BACK.l + 200} y2={BACK.t + 320} stroke={INK} strokeWidth={5} />
			<rect x={BACK.l + 180} y={BACK.t + 150} width={12} height={50} rx={5} fill="#EDEDED" stroke={INK} strokeWidth={3} />
			<rect x={BACK.l + 208} y={BACK.t + 150} width={12} height={50} rx={5} fill="#EDEDED" stroke={INK} strokeWidth={3} />
			<Sign x={BACK.l + 40} y={BACK.t + 340} w={320} h={46} text="СВОЮ ЕДУ ПОДПИСЫВАТЬ" fs={20} c="#F9E27A" rot={-1} />
			<NightWindow x={620} y={380} w={260} h={300} seed={5} />
			{/* холодильник с магнитами */}
			<g transform={`translate(260 ${BACK.b - 4})`}>
				<rect x={-120} y={-820} width={240} height={820} rx={16} fill="#EDEFF2" stroke={INK} strokeWidth={6} />
				<rect x={-120} y={-820} width={240} height={820} rx={16} fill="url(#o-body-shade)" />
				<line x1={-120} y1={-540} x2={120} y2={-540} stroke={INK} strokeWidth={5} />
				<rect x={80} y={-760} width={14} height={110} rx={6} fill="#B4B9C0" stroke={INK} strokeWidth={3} />
				<Sign x={-90} y={-740} w={110} h={64} text="ЧУЖОЕ НЕ БРАТЬ" fs={16} c="#fff" rot={-3} />
				<Sticky x={30} y={-730} c="#F2A3C0" rot={4} text="ВИКА!" />
				<rect x={-84} y={-640} width={34} height={26} fill="#E4572E" stroke={INK} strokeWidth={3} />
				<circle cx={-20} cy={-626} r={14} fill="#F2C14E" stroke={INK} strokeWidth={3} />
				<rect x={20} y={-648} width={44} height={30} fill="#6EC3F2" stroke={INK} strokeWidth={3} />
			</g>
			{/* столешница, кофемашина, микроволновка */}
			<g transform={`translate(700 ${BACK.b - 4})`}>
				<rect x={-280} y={-300} width={560} height={300} fill="#A89A82" stroke={INK} strokeWidth={6} />
				<rect x={-300} y={-324} width={600} height={26} rx={6} fill="#D8D0C0" stroke={INK} strokeWidth={5} />
				<g transform="translate(-170 -324)">
					<rect x={-50} y={-130} width={100} height={130} rx={10} fill="#2C2F36" stroke={INK} strokeWidth={5} />
					<rect x={-34} y={-110} width={68} height={32} rx={4} fill="#101216" />
					<circle cx={20} cy={-96} r={6} fill="#E4572E" />
					<rect x={-22} y={-40} width={44} height={36} rx={4} fill="#9AA0A8" />
				</g>
				<g transform="translate(60 -324)">
					<rect x={-80} y={-100} width={160} height={100} rx={8} fill="#E9ECEF" stroke={INK} strokeWidth={5} />
					<rect x={-66} y={-86} width={96} height={70} rx={6} fill="#2B3A4A" />
					<rect x={-66} y={-86} width={96} height={70} rx={6} fill="url(#s-glass)" />
					<circle cx={52} cy={-60} r={10} fill="#C23D17" />
				</g>
				<g transform="translate(220 -324)">
					<path d="M-26,0 L26,0 L20,-70 L-20,-70 Z" fill="#fff" stroke={INK} strokeWidth={4} />
					<path d="M20,-56 q22,4 14,28" stroke={INK} strokeWidth={4} fill="none" />
				</g>
			</g>
			<Clock x={540} y={BACK.t + 40} r={0} />
		</g>
		<Atmos rays={false} warm={0.03} />
	</g>
);

/* ─────────────── 5. Новогодняя зона ─────────────── */
const NY: Room = {wall: '#E3D6CA', side: '#CDBDAE', ceiling: '#EFE6DB', floor: '#9A6B4A', floorLine: '#7E5439', baseboard: '#6F4B33'};

export const NewYearZone: React.FC<{mess?: number}> = ({mess = 0}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(NY as RoomX, 'planks')}
			<CeilingPanels cols={2} color="#FFEBC2" />
			<NightWindow x={620} y={390} w={280} h={360} seed={8} />
			<Garland x1={BACK.l} x2={620} y={BACK.t + 20} sag={50} off={mess > 0.3 ? [2, 5, 6, 8] : []} />
			<Garland x1={620} x2={BACK.r} y={BACK.t + 20} sag={34} off={mess > 0.3 ? [3] : []} colors={['#6EC3F2', '#E4572E', '#F2C14E']} />
			{/* баннер */}
			<g transform={`rotate(${mess > 0.5 ? -7 : -1} 400 520)`}>
				<path d="M200,470 L600,470 L600,560 L200,560 Z" fill="#E4572E" stroke={INK} strokeWidth={5} />
				<text x={400} y={530} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={42} fill="#fff" letterSpacing="-1">
					С НОВЫМ ГОДОМ!
				</text>
				{mess > 0.5 && <path d="M520,470 l30,-30 l-6,40 Z" fill="#E4572E" stroke={INK} strokeWidth={4} />}
			</g>
			{/* снежинки из бумаги */}
			{[
				[230, 640],
				[330, 700],
				[480, 620],
			].map(([sx, sy], i) => (
				<g key={i} stroke="#fff" strokeWidth={5} strokeLinecap="round" opacity={0.95}>
					{[0, 45, 90, 135].map((a) => (
						<line key={a} x1={sx - 26} y1={sy} x2={sx + 26} y2={sy} transform={`rotate(${a} ${sx} ${sy})`} />
					))}
				</g>
			))}
			<Tree x={300} y={floorY(1.28)} s={1.1} mess={mess} />
			{/* стол с едой */}
			<g transform={`translate(780 ${floorY(1.3)})`}>
				<rect x={-250} y={-200} width={500} height={24} rx={5} fill="#F7F4EC" stroke={INK} strokeWidth={5} />
				<path d="M-230,-176 L230,-176 L214,0 L-214,0 Z" fill="#B3414A" stroke={INK} strokeWidth={5} opacity={0.95} />
				<path d="M-230,-176 L230,-176 L214,0 L-214,0 Z" fill="url(#o-body-shade)" />
				{/* миски */}
				<g transform="translate(-150 -200)">
					<ellipse cx={0} cy={0} rx={48} ry={10} fill="#fff" stroke={INK} strokeWidth={4} />
					<path d="M-44,0 Q0,-50 44,0 Z" fill="#E9B8A0" stroke={INK} strokeWidth={4} />
					<text x={0} y={-8} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={12} fill={INK}>ОЛИВЬЕ</text>
				</g>
				<g transform="translate(-40 -200)">
					{[0, 1, 2, 3].map((i) => (
						<circle key={i} cx={-30 + i * 20} cy={-14 - (i % 2) * 8} r={16} fill="#F29A3A" stroke={INK} strokeWidth={3.5} />
					))}
				</g>
				<g transform="translate(90 -200)">
					<rect x={-40} y={-36} width={80} height={36} rx={6} fill="#fff" stroke={INK} strokeWidth={4} />
					{[0, 1, 2].map((i) => (
						<rect key={i} x={-32 + i * 24} y={-30} width={20} height={14} fill={['#C23D17', '#F2C14E', '#7BCB8A'][i]} stroke={INK} strokeWidth={2} />
					))}
				</g>
				<g transform="translate(190 -200)">
					<rect x={-14} y={-56} width={28} height={56} rx={8} fill="#2E7D5B" stroke={INK} strokeWidth={4} />
					<rect x={-6} y={-76} width={12} height={22} fill="#2E7D5B" stroke={INK} strokeWidth={3.5} />
					<text x={0} y={-22} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={9} fill="#fff">ШАМП.</text>
				</g>
				<Sign x={-90} y={-130} w={180} h={40} text="НЕ ДЛЯ ОТДЕЛА" fs={18} c="#F9E27A" rot={mess > 0.3 ? 3 : 0} />
			</g>
			{/* подарки и мишура */}
			<Gift x={100} y={floorY(1.2)} c="#3C5A9A" r="#F2C14E" open={mess > 0.4} />
			<Gift x={170} y={floorY(1.35)} w={110} h={90} c="#E4572E" r="#fff" open={mess > 0.4} />
			<Gift x={470} y={floorY(1.35)} w={80} h={70} c="#2E7D5B" r="#F2C14E" open={mess > 0.3} />
			<g>
				{[
					[560, 1480, '#E4572E'],
					[640, 1500, '#F2C14E'],
					[420, 1510, '#6EC3F2'],
				].map(([bx, by, col], i) => (
					<g key={i}>
						<ellipse cx={bx as number} cy={(by as number) - 2} rx={22} ry={26} fill={col as string} stroke={INK} strokeWidth={3.5} />
						<ellipse cx={(bx as number) - 7} cy={(by as number) - 10} rx={5} ry={8} fill="#fff" opacity={0.6} />
						<path d={`M${bx},${(by as number) + 24} q-6,20 4,40`} stroke={INK} strokeWidth={2.5} fill="none" />
					</g>
				))}
			</g>
			{mess > 0.5 &&
				Array.from({length: 14}).map((_, i) => <circle key={i} cx={80 + rnd(i) * 900} cy={1500 + rnd(i + 3) * 330} r={6 + rnd(i + 9) * 8} fill={['#E4572E', '#F2C14E', '#6EC3F2', '#C0C0C8'][i % 4]} opacity={0.9} />)}
		</g>
		<Atmos warm={0.1} />
	</g>
);

/* ─────────────── 6. Серия 2: Саша у монитора и открытый офис за стеклом ─────────────── */
/** Места на сторонах серии 2: сторона А (Саша, Артём), сторона Б (Ника, Павел, Лера). */
export const OFF2_SEATS_A = [335, 745];
export const OFF2_SEATS_B = [130, 540, 950];

export const OfficeSideBG: React.FC<{side: 'A' | 'B'}> = ({side}) => (
	<g>
		<g filter="url(#s-dof)">
			{side === 'A' ? (
				<g>
					{SHELL(SASHA as RoomX, 'carpet')}
					<CeilingPanels cols={2} color="#BFD2FF" />
					{/* стойка с серверами справа */}
					<g transform="translate(1010 0)">
						<rect x={-70} y={BACK.t + 120} width={140} height={BACK.b - BACK.t - 140} fill="#14161D" stroke={INK} strokeWidth={5} />
						{Array.from({length: 10}).map((_, i) => (
							<g key={i}>
								<rect x={-60} y={BACK.t + 136 + i * 70} width={120} height={56} fill="#242833" stroke="#000" strokeWidth={2} />
								<circle cx={-44} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i) > 0.6 ? '#E4572E' : '#7BCB8A'} />
								<circle cx={-28} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i + 9) > 0.5 ? '#7BCB8A' : '#F2C14E'} />
							</g>
						))}
					</g>
					{/* доска с записками */}
					<rect x={BACK.l + 10} y={BACK.t + 60} width={330} height={250} fill="#C9B28A" stroke={INK} strokeWidth={6} />
					{[
						[20, 20, '#F9E27A', 'НЕ БАГ'],
						[100, 40, '#F2A3C0', 'ДОСТУП'],
						[190, 24, '#9AD7A8', 'ЛОГИ'],
						[40, 120, '#8EC9F0', 'ПАРОЛЬ?'],
						[150, 130, '#F9E27A', 'БЭКАП'],
						[240, 110, '#F2A3C0', 'ID 11'],
					].map(([sx, sy, col, t], i) => (
						<Sticky key={i} x={BACK.l + 10 + (sx as number)} y={BACK.t + 60 + (sy as number)} c={col as string} rot={(i % 3) * 3 - 3} text={t as string} />
					))}
					{/* монитор Саши: поверх рисуется живой экран */}
					<Monitor x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} glow="#FFB86B" screen={<BlokkerScreen x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} title="Участники" />} />
					<Garland x1={SCREEN_B.x} x2={SCREEN_B.x + SCREEN_B.w} y={SCREEN_B.y - 18} sag={22} colors={['#E4572E', '#F2C14E']} />
					{/* детали угла Саши: плакаты, полка с техникой, часы, ёлка, провода */}
					<Frame x={BACK.l + 10} y={BACK.t + 340} w={110} h={150} c="#6EC3F2" />
					<Sign x={BACK.l + 140} y={BACK.t + 360} w={190} h={52} text="ПЕРЕЗАГРУЗИЛ?" fs={20} c="#F9E27A" rot={-2} />
					<Sign x={BACK.l + 140} y={BACK.t + 440} w={190} h={52} text="НЕ БАГ, ФИЧА" fs={20} c="#FBFAF7" rot={1.5} />
					<Clock x={BACK.l + 70} y={BACK.t + 600} r={38} />
					<rect x={500} y={BACK.t + 410} width={380} height={14} fill="#3B3F4B" stroke={INK} strokeWidth={4} />
					{[[520, 60, 56, '#4A4F5C'], [595, 84, 40, '#2F3340'], [690, 50, 48, '#5A5F6C'], [760, 100, 34, '#3B3F4B']].map(([bx, bw, bh, bc], i) => (
						<g key={i}>
							<rect x={bx as number} y={BACK.t + 410 - (bh as number)} width={bw as number} height={bh as number} fill={bc as string} stroke={INK} strokeWidth={4} />
							<circle cx={(bx as number) + 12} cy={BACK.t + 410 - (bh as number) / 2} r={4} fill={i % 2 ? '#7BCB8A' : '#E4572E'} />
						</g>
					))}
					<g transform={`translate(560 ${BACK.t + 640})`}>
						<rect x={0} y={0} width={210} height={150} fill="#B8A07C" stroke={INK} strokeWidth={5} />
						<text x={105} y={64} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={24} fill={INK}>
							ВЫХОДНЫХ
						</text>
						<text x={105} y={100} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={24} fill={ACC}>
							НЕТ
						</text>
					</g>
					<Plant x={BACK.l + 30} y={floorY(1.05)} s={0.9} />
					<Tree x={880} y={floorY(1.1)} s={0.5} />
					<Gift x={810} y={floorY(1.1)} w={60} h={50} c="#E4572E" r="#F2C14E" />
					<Gift x={940} y={floorY(1.12)} w={56} h={46} c="#3C5A9A" r="#fff" />
					<path d={`M${BACK.l + 40},${BACK.b - 10} Q300,${BACK.b + 70} 520,${BACK.b + 12} T900,${BACK.b + 30}`} stroke="#0C0D10" strokeWidth={8} fill="none" />
					{OFF2_SEATS_A.map((x, i) => (
						<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#1F2230', '#2B2F3C'][i % 2]} />
					))}
				</g>
			) : (
				<g>
					{SHELL(OFFICE as RoomX, 'tiles')}
					<CeilingPanels />
					<rect x={BACK.l} y={BACK.t + 500} width={BACK.r - BACK.l} height={8} fill="#C0C8D0" />
					<rect x={BACK.l} y={BACK.t + 508} width={BACK.r - BACK.l} height={BACK.b - BACK.t - 530} fill="#CED5DC" />
					<NightWindow x={150} y={400} w={330} h={420} seed={2} />
					<Clock x={720} y={430} />
					<Sign x={640} y={560} w={230} h={60} text="КАК СТАТЬ ЛИДЕРОМ" fs={20} c="#F7F4EC" />
					<Sign x={700} y={900} w={150} h={52} text="ЗАДАЧИ" fs={24} c="#FBFAF7" rot={-1.5} />
					<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={44} />
					<Plant x={BACK.l + 40} y={floorY(1.05)} s={0.9} />
					<Tree x={960} y={floorY(1.12)} s={0.55} />
					{/* стеклянная перегородка с жалюзи поверх заднего плана */}
					<g opacity={0.9}>
						<rect x={520} y={BACK.t + 280} width={330} height={300} fill="#BFD2DD" stroke={INK} strokeWidth={6} />
						{Array.from({length: 11}).map((_, i) => (
							<line key={i} x1={520} y1={BACK.t + 296 + i * 26} x2={850} y2={BACK.t + 296 + i * 26} stroke="#8AA0AE" strokeWidth={5} />
						))}
						<rect x={520} y={BACK.t + 280} width={330} height={300} fill="url(#s-glass)" />
					</g>
					{/* детали открытого офиса: столы с мониторами, кофемашина, подарки, плакаты */}
					<Frame x={560} y={930} w={96} h={72} c="#7FA2C4" />
					<Desk x={300} y={floorY(1.2)} w={300} k={1.1} screen={<g><rect x={-52} y={-242} width={104} height={14} fill="#CFE0F5" /><rect x={-52} y={-222} width={70} height={8} fill="#B7C4D2" /></g>} />
					<Desk x={790} y={floorY(1.2)} w={300} k={1.1} />
					<g transform={`translate(1010 ${floorY(1.1) - 4})`}>
						<rect x={-50} y={-140} width={100} height={140} rx={8} fill="#E9ECEF" stroke={INK} strokeWidth={5} />
						<rect x={-36} y={-116} width={72} height={26} rx={4} fill="#6EC3F2" opacity={0.7} />
						<circle cx={0} cy={-60} r={10} fill="#C23D17" />
					</g>
					<Gift x={870} y={floorY(1.12)} c="#E4572E" r="#F2C14E" />
					<Gift x={780} y={floorY(1.14)} w={70} h={60} c="#3C5A9A" r="#fff" />
					{OFF2_SEATS_B.map((x, i) => (
						<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57', '#2F333D'][i % 3]} />
					))}
				</g>
			)}
		</g>
		<Atmos rays={false} warm={0.04} />
	</g>
);

/* ─────────────── 7. Серия 3: стол с подарками в общем офисе ─────────────── */
const GiftPile: React.FC<{x: number; y: number; k?: number}> = ({x, y, k = 1}) => (
	<g transform={`translate(${x} ${y}) scale(${k})`}>
		<Gift x={-70} y={0} w={80} h={64} c="#E4572E" r="#F2C14E" />
		<Gift x={20} y={0} w={70} h={58} c="#3C5A9A" r="#fff" />
		<Gift x={-30} y={-62} w={64} h={52} c="#7BCB8A" r="#fff" />
		<Gift x={50} y={-56} w={46} h={44} c="#F2C14E" r="#E4572E" />
	</g>
);

export const OfficeSideBG3: React.FC<{side: 'A' | 'B'}> = ({side}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(OFFICE as RoomX, 'tiles')}
			<CeilingPanels />
			<rect x={BACK.l} y={BACK.t + 500} width={BACK.r - BACK.l} height={8} fill="#C0C8D0" />
			<rect x={BACK.l} y={BACK.t + 508} width={BACK.r - BACK.l} height={BACK.b - BACK.t - 530} fill="#CED5DC" />
			<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={44} />
			{side === 'A' ? (
				<g>
					{/* большой монитор: поверх рисуется живой экран */}
					<Monitor x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} glow="#FFB86B" screen={<BlokkerScreen x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} title="Тайный Санта" />} />
					<Garland x1={SCREEN_B.x} x2={SCREEN_B.x + SCREEN_B.w} y={SCREEN_B.y - 18} sag={22} colors={['#E4572E', '#F2C14E']} />
					<Frame x={BACK.l + 20} y={BACK.t + 60} w={120} h={160} c="#E4572E" />
					<Sign x={BACK.l + 10} y={BACK.t + 250} w={200} h={52} text="С НОВЫМ ГОДОМ!" fs={20} c="#F9E27A" rot={-2} />
					<Clock x={BACK.l + 80} y={BACK.t + 420} r={40} />
					<Sign x={600} y={760} w={290} h={56} text="ПОДАРКИ — ДО 1000 ₽" fs={20} c="#FBFAF7" rot={1.5} />
					<GiftPile x={230} y={floorY(1.1)} k={1.1} />
					<Tree x={900} y={floorY(1.1)} s={0.6} />
					<Gift x={800} y={floorY(1.12)} w={60} h={50} c="#E4572E" r="#F2C14E" />
					<Plant x={BACK.l + 30} y={floorY(1.05)} s={0.9} />
					{OFF2_SEATS_A.map((x, i) => (
						<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57'][i % 2]} />
					))}
				</g>
			) : (
				<g>
					<NightWindow x={150} y={400} w={330} h={420} seed={5} />
					<Clock x={720} y={430} />
					<Sign x={560} y={560} w={300} h={56} text="КОРПОРАТИВ: ЯВКА ОБЯЗАТЕЛЬНА" fs={15} c="#F7F4EC" />
					<Frame x={600} y={660} w={110} h={80} c="#7FA2C4" />
					<Sign x={730} y={680} w={150} h={52} text="ЗАДАЧИ" fs={24} c="#FBFAF7" rot={-1.5} />
					<GiftPile x={820} y={floorY(1.12)} k={1.0} />
					<Tree x={980} y={floorY(1.12)} s={0.55} />
					<Desk x={290} y={floorY(1.2)} w={300} k={1.1} />
					<Plant x={BACK.l + 40} y={floorY(1.05)} s={0.9} />
					<g transform={`translate(600 ${floorY(1.1) - 4})`}>
						<rect x={-50} y={-140} width={100} height={140} rx={8} fill="#E9ECEF" stroke={INK} strokeWidth={5} />
						<rect x={-36} y={-116} width={72} height={26} rx={4} fill="#6EC3F2" opacity={0.7} />
						<circle cx={0} cy={-60} r={10} fill="#C23D17" />
					</g>
					{OFF2_SEATS_B.map((x, i) => (
						<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57', '#2F333D'][i % 3]} />
					))}
				</g>
			)}
		</g>
		<Atmos rays={false} warm={0.04} />
	</g>
);

/* ─────────────── 8. Календарь на стене: с серии 5, дата = 1 декабря + номер серии, едва заметный ─────────────── */
export const WallCalendar: React.FC<{x: number; y: number; day: number; month?: string; k?: number}> = ({x, y, day, month = 'ДЕКАБРЬ', k = 1}) => (
	<g transform={`translate(${x} ${y}) scale(${k})`} opacity={0.45}>
		{/* гвоздь и петля */}
		<circle cx={65} cy={-30} r={7} fill="#6B665D" stroke={INK} strokeWidth={3} />
		<path d="M65,-30 L30,4 M65,-30 L100,4" stroke={INK} strokeWidth={3} fill="none" />
		{/* тень и листок */}
		<rect x={8} y={10} width={130} height={190} rx={6} fill="#000" opacity={0.16} />
		<rect x={0} y={0} width={130} height={190} rx={6} fill="#FFFFFF" stroke={INK} strokeWidth={5} />
		<rect x={0} y={0} width={130} height={44} rx={6} fill="#E4572E" stroke={INK} strokeWidth={5} />
		<text x={65} y={31} textAnchor="middle" fontFamily="Inter" fontWeight={800} fontSize={21} fill="#fff">
			{month}
		</text>
		<text x={65} y={118} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={day > 9 ? 78 : 92} fill={INK}>
			{day}
		</text>
		{/* строки сетки дней */}
		{[0, 1, 2].map((r) => (
			<path key={r} d={`M14,${140 + r * 16} L116,${140 + r * 16}`} stroke="#B9B2A4" strokeWidth={5} strokeDasharray="8 6" strokeLinecap="round" />
		))}
		<circle cx={30} cy={-2} r={5} fill="#8A8A90" stroke={INK} strokeWidth={2} />
		<circle cx={100} cy={-2} r={5} fill="#8A8A90" stroke={INK} strokeWidth={2} />
	</g>
);

/* ─────────────── 9. Серия 5: кухня, сторона А у стола (Ника, Лера), сторона Б у кофемашины (Максим, Алиса) ─────────────── */
export const OfficeSideBG5: React.FC<{side: 'A' | 'B'; day: number}> = ({side, day}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(KITCH as RoomX, 'tiles')}
			<CeilingPanels cols={2} />
			{Array.from({length: 11 * 5}).map((_, i) => {
				const cx = i % 11;
				const r = Math.floor(i / 11);
				return <rect key={i} x={BACK.l + 10 + cx * 70} y={BACK.t + 520 + r * 52} width={66} height={48} fill={(cx + r) % 2 ? '#F4F1E8' : '#E8E4D8'} stroke="#000" strokeOpacity={0.12} strokeWidth={2} />;
			})}
			<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={40} colors={['#E4572E', '#F2C14E', '#6EC3F2']} />
			{side === 'A' ? (
				<g>
					<rect x={BACK.l + 250} y={BACK.t + 60} width={200} height={290} fill="#8FA7B8" stroke={INK} strokeWidth={6} />
					<line x1={BACK.l + 350} y1={BACK.t + 60} x2={BACK.l + 350} y2={BACK.t + 350} stroke={INK} strokeWidth={5} />
					<Sign x={BACK.l + 245} y={BACK.t + 372} w={230} h={46} text="СВОЮ ЕДУ ПОДПИСЫВАТЬ" fs={13} c="#F9E27A" rot={-1} />
					<NightWindow x={660} y={340} w={250} h={290} seed={5} />
					<g transform={`translate(260 ${BACK.b - 4})`}>
						<rect x={-120} y={-820} width={240} height={820} rx={16} fill="#EDEFF2" stroke={INK} strokeWidth={6} />
						<rect x={-120} y={-820} width={240} height={820} rx={16} fill="url(#o-body-shade)" />
						<line x1={-120} y1={-540} x2={120} y2={-540} stroke={INK} strokeWidth={5} />
						<rect x={80} y={-760} width={14} height={110} rx={6} fill="#B4B9C0" stroke={INK} strokeWidth={3} />
						<Sign x={-90} y={-740} w={110} h={64} text="ЧУЖОЕ НЕ БРАТЬ" fs={16} c="#fff" rot={-3} />
						<Sticky x={30} y={-730} c="#F2A3C0" rot={4} text="ВИКА!" />
						<rect x={-84} y={-640} width={34} height={26} fill="#E4572E" stroke={INK} strokeWidth={3} />
						<circle cx={-20} cy={-626} r={14} fill="#F2C14E" stroke={INK} strokeWidth={3} />
					</g>
					<WallCalendar x={520} y={1000} day={day} k={1.0} />
					<Tree x={960} y={floorY(1.1)} s={0.55} />
					<Plant x={BACK.r - 60} y={floorY(1.05)} s={0.8} />
				</g>
			) : (
				<g>
					<rect x={BACK.l + 10} y={BACK.t + 60} width={380} height={290} fill="#8FA7B8" stroke={INK} strokeWidth={6} />
					<line x1={BACK.l + 200} y1={BACK.t + 60} x2={BACK.l + 200} y2={BACK.t + 350} stroke={INK} strokeWidth={5} />
					<Sign x={BACK.l + 20} y={BACK.t + 350} w={260} h={40} text="КОФЕ — ЗА СВОЙ СЧЁТ" fs={15} c="#FBFAF7" rot={1} />
					<Sign x={600} y={BACK.t + 120} w={300} h={56} text="МИКРОВОЛНОВКА — ПО ГРАФИКУ" fs={14} c="#F7F4EC" />
					<Frame x={640} y={BACK.t + 200} w={110} h={80} c="#7FA2C4" />
					<g transform={`translate(620 ${BACK.b - 4})`}>
						<rect x={-320} y={-300} width={640} height={300} fill="#A89A82" stroke={INK} strokeWidth={6} />
						<rect x={-340} y={-324} width={680} height={26} rx={6} fill="#D8D0C0" stroke={INK} strokeWidth={5} />
						<g transform="translate(190 -324)">
							<rect x={-70} y={-180} width={140} height={180} rx={12} fill="#2C2F36" stroke={INK} strokeWidth={6} />
							<rect x={-48} y={-152} width={96} height={44} rx={5} fill="#101216" />
							<circle cx={30} cy={-130} r={7} fill="#E4572E" />
							<rect x={-30} y={-56} width={60} height={50} rx={5} fill="#9AA0A8" />
						</g>
						<g transform="translate(-170 -324)">
							<rect x={-90} y={-110} width={180} height={110} rx={8} fill="#E9ECEF" stroke={INK} strokeWidth={5} />
							<rect x={-74} y={-94} width={108} height={78} rx={6} fill="#2B3A4A" />
							<circle cx={58} cy={-66} r={11} fill="#C23D17" />
						</g>
						<g transform="translate(285 -324)">
							<path d="M-26,0 L26,0 L20,-70 L-20,-70 Z" fill="#fff" stroke={INK} strokeWidth={4} />
							<path d="M20,-56 q22,4 14,28" stroke={INK} strokeWidth={4} fill="none" />
						</g>
					</g>
					<WallCalendar x={154} y={900} day={day} k={0.8} />
					<Tree x={140} y={floorY(1.1)} s={0.55} />
				</g>
			)}
			{OFF2_SEATS_A.map((x, i) => (
				<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57'][i % 2]} />
			))}
		</g>
		<Atmos rays={false} warm={0.03} />
	</g>
);

/* ─────────────── 10. Серия 6: рабочее место Кирилла (сторона А: Кирилл, Саша; сторона Б: Артём, Павел) ─────────────── */
export const OfficeSideBG6: React.FC<{side: 'A' | 'B'; day: number}> = ({side, day}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(OFFICE as RoomX, 'tiles')}
			<CeilingPanels />
			<rect x={BACK.l} y={BACK.t + 500} width={BACK.r - BACK.l} height={8} fill="#C0C8D0" />
			<rect x={BACK.l} y={BACK.t + 508} width={BACK.r - BACK.l} height={BACK.b - BACK.t - 530} fill="#CED5DC" />
			<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={44} />
			{side === 'A' ? (
				<g>
					<Monitor x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} glow="#FF9C8A" screen={<BlokkerScreen x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} title="Бюджет игры" />} />
					<Sign x={BACK.l + 10} y={BACK.t + 80} w={230} h={52} text="СВЕРКА — ПО ПЯТНИЦАМ" fs={15} c="#FBFAF7" rot={-1.5} />
					{/* полка с папками */}
					<rect x={BACK.l + 10} y={BACK.t + 250} width={250} height={10} fill="#8A7550" stroke={INK} strokeWidth={4} />
					{['#3C5A9A', '#E4572E', '#7BCB8A', '#F2C14E', '#8E94B0', '#3C5A9A'].map((c, i) => (
						<rect key={i} x={BACK.l + 24 + i * 38} y={BACK.t + 170} width={30} height={80} fill={c} stroke={INK} strokeWidth={4} />
					))}
					<Sign x={BACK.l + 10} y={BACK.t + 290} w={170} h={44} text="ОТЧЁТНОСТЬ" fs={20} c="#F9E27A" rot={1} />
					<WallCalendar x={520} y={900} day={day} k={1.15} />
					<Tree x={960} y={floorY(1.1)} s={0.55} />
					<Plant x={BACK.l + 30} y={floorY(1.05)} s={0.9} />
				</g>
			) : (
				<g>
					<NightWindow x={150} y={400} w={330} h={420} seed={5} />
					<Clock x={720} y={430} />
					<Sign x={560} y={560} w={300} h={56} text="ПОДАРКИ — ДО 1000 ₽" fs={20} c="#F7F4EC" />
					<Sign x={600} y={650} w={260} h={52} text="КАЗНА — ПО ЧЕКАМ" fs={15} c="#FBFAF7" rot={-1} />
					<WallCalendar x={520} y={900} day={day} k={1.15} />
					<Tree x={980} y={floorY(1.12)} s={0.55} />
					<Gift x={800} y={floorY(1.12)} w={60} h={50} c="#E4572E" r="#F2C14E" />
					<Plant x={BACK.l + 40} y={floorY(1.05)} s={0.9} />
				</g>
			)}
			{OFF2_SEATS_A.map((x, i) => (
				<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57'][i % 2]} />
			))}
		</g>
		<Atmos rays={false} warm={0.04} />
	</g>
);

/* ─────────────── 11. Серия 7: общий офис (сторона А: Виктория, Алиса; сторона Б: Павел, Максим) ─────────────── */
export const OfficeSideBG7: React.FC<{side: 'A' | 'B'; day: number}> = ({side, day}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(OFFICE as RoomX, 'tiles')}
			<CeilingPanels />
			<rect x={BACK.l} y={BACK.t + 500} width={BACK.r - BACK.l} height={8} fill="#C0C8D0" />
			<rect x={BACK.l} y={BACK.t + 508} width={BACK.r - BACK.l} height={BACK.b - BACK.t - 530} fill="#CED5DC" />
			<Garland x1={BACK.l} x2={BACK.r} y={BACK.t + 30} sag={44} />
			{side === 'A' ? (
				<g>
					<Monitor x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} glow="#FFB86B" screen={<BlokkerScreen x={SCREEN_B.x} y={SCREEN_B.y} w={SCREEN_B.w} h={SCREEN_B.h} title="Тайный Санта" />} />
					<Frame x={BACK.l + 20} y={BACK.t + 70} w={120} h={160} c="#E4572E" />
					<Sign x={BACK.l + 10} y={BACK.t + 260} w={230} h={52} text="РЕГЛАМЕНТ — НА СТЕНЕ" fs={14} c="#F9E27A" rot={-2} />
					<WallCalendar x={150} y={1010} day={day} k={1.0} />
					<Tree x={960} y={floorY(1.1)} s={0.55} />
					<Plant x={BACK.l + 30} y={floorY(1.05)} s={0.9} />
				</g>
			) : (
				<g>
					<NightWindow x={150} y={400} w={330} h={420} seed={2} />
					<Clock x={720} y={430} />
					<Sign x={560} y={560} w={330} h={56} text="ПРЕМИЯ — ПО РЕГЛАМЕНТУ" fs={17} c="#F7F4EC" />
					<WallCalendar x={400} y={1010} day={day} k={1.0} />
					<Tree x={980} y={floorY(1.12)} s={0.55} />
					<Gift x={820} y={floorY(1.12)} w={60} h={50} c="#3C5A9A" r="#fff" />
					<Plant x={BACK.l + 40} y={floorY(1.05)} s={0.9} />
				</g>
			)}
			{OFF2_SEATS_A.map((x, i) => (
				<Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#3B3F4A', '#454A57'][i % 2]} />
			))}
		</g>
		<Atmos rays={false} warm={0.04} />
	</g>
);

/* ─────────────── 12. Серия 8: кухня (сторона А: Ника, Лера за столом; сторона Б: Женя у кофемашины) ─────────────── */
export const KitchenSideBG8: React.FC<{side: 'A' | 'B'; day: number}> = ({side, day}) => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(KITCH as RoomX, 'tiles')}
			<CeilingPanels cols={2} />
			{Array.from({length: 11 * 5}).map((_, i) => {
				const cx = i % 11;
				const r = Math.floor(i / 11);
				return <rect key={i} x={BACK.l + 10 + cx * 70} y={BACK.t + 520 + r * 52} width={66} height={48} fill={(cx + r) % 2 ? '#F4F1E8' : '#E8E4D8'} stroke="#000" strokeOpacity={0.12} strokeWidth={2} />;
			})}
			{side === 'A' ? (
				<g>
					<Sign x={400} y={BACK.t + 120} w={320} h={46} text="СВОЮ ЕДУ ПОДПИСЫВАТЬ" fs={20} c="#F9E27A" rot={-1} />
					<NightWindow x={720} y={380} w={260} h={300} seed={5} />
					<g transform={`translate(260 ${BACK.b - 4})`}>
						<rect x={-120} y={-820} width={240} height={820} rx={16} fill="#EDEFF2" stroke={INK} strokeWidth={6} />
						<rect x={-120} y={-820} width={240} height={820} rx={16} fill="url(#o-body-shade)" />
						<line x1={-120} y1={-540} x2={120} y2={-540} stroke={INK} strokeWidth={5} />
						<Sign x={-90} y={-740} w={110} h={64} text="ЧУЖОЕ НЕ БРАТЬ" fs={16} c="#fff" rot={-3} />
						<Sticky x={30} y={-730} c="#F2A3C0" rot={4} text="ВИКА!" />
					</g>
					<WallCalendar x={560} y={880} day={day} k={1.1} />
				</g>
			) : (
				<g>
					<NightWindow x={130} y={380} w={300} h={320} seed={6} />
					<Sign x={520} y={420} w={360} h={56} text="КОФЕ — ПО ГРАФИКУ" fs={20} c="#F7F4EC" rot={1} />
					<g transform={`translate(640 ${BACK.b - 4})`}>
						<rect x={-380} y={-300} width={760} height={300} fill="#A89A82" stroke={INK} strokeWidth={6} />
						<rect x={-400} y={-324} width={800} height={26} rx={6} fill="#D8D0C0" stroke={INK} strokeWidth={5} />
						<g transform="translate(-170 -324)">
							<rect x={-80} y={-210} width={160} height={210} rx={14} fill="#2C2F36" stroke={INK} strokeWidth={6} />
							<rect x={-56} y={-180} width={112} height={50} rx={6} fill="#101216" />
							<circle cx={34} cy={-154} r={8} fill="#E4572E" />
							<rect x={-34} y={-70} width={68} height={56} rx={6} fill="#9AA0A8" />
						</g>
						<g transform="translate(130 -324)">
							<rect x={-110} y={-130} width={220} height={130} rx={10} fill="#E9ECEF" stroke={INK} strokeWidth={6} />
							<rect x={-92} y={-112} width={130} height={94} rx={8} fill="#2B3A4A" />
							<circle cx={72} cy={-80} r={12} fill="#C23D17" />
						</g>
						<g transform="translate(300 -324)">
							<path d="M-26,0 L26,0 L20,-70 L-20,-70 Z" fill="#fff" stroke={INK} strokeWidth={4} />
						</g>
					</g>
					<WallCalendar x={870} y={470} day={day} k={0.9} />
				</g>
			)}
			{side === 'A' && OFF2_SEATS_A.map((x, i) => <Chair key={i} x={x} y={MEET_SEAT_Y + 4} k={1.05} c={['#C9573A', '#3C6E8F'][i % 2]} />)}
			{side === 'B' && <Chair x={540} y={MEET_SEAT_Y + 4} k={1.05} c="#3B3F4A" />}
		</g>
		<Atmos rays={false} warm={0.03} />
	</g>
);

/* ─────────────── 13. Серия 9: переговорная после работы (стороны А/Б как в серии 1; свет и затемнение — в эпизоде) ─────────────── */
export const MeetingDarkSideBG9: React.FC<{side: 'A' | 'B'; day: number}> = ({side, day}) => (
	<g>
		<MeetingSideBG side={side} />
		{side === 'B' ? (
			<g>
				{/* большой экран погашен */}
				<rect x={SCREEN_B.x + 8} y={SCREEN_B.y + 8} width={SCREEN_B.w - 16} height={SCREEN_B.h - 16} rx={4} fill="#151821" />
				<path d={`M${SCREEN_B.x + 60},${SCREEN_B.y + SCREEN_B.h - 8} L${SCREEN_B.x + 190},${SCREEN_B.y + 8} L${SCREEN_B.x + 230},${SCREEN_B.y + 8} L${SCREEN_B.x + 100},${SCREEN_B.y + SCREEN_B.h - 8} Z`} fill="#fff" opacity={0.05} />
				<WallCalendar x={720} y={800} day={day} k={0.9} />
			</g>
		) : (
			<WallCalendar x={200} y={990} day={day} k={0.8} />
		)}
	</g>
);

/* ─────────────── 14. Серия 10: рабочее место Саши (одна сторона: Саша сидит между двумя мониторами, Лера стоит справа от него) ─────────────── */
/** Фон: тёмная стена, стойка с серверами, доска со стикерами. Календаря нет (на месте Саши его не было, не добавляем). Монитор справа — Блоккер, слева — код. */
export const SashaDeskBG10: React.FC = () => (
	<g>
		<g filter="url(#s-dof)">
			{SHELL(SASHA as RoomX, 'carpet')}
			<g transform="translate(900 0)">
				<rect x={-70} y={BACK.t + 120} width={140} height={BACK.b - BACK.t - 140} fill="#14161D" stroke={INK} strokeWidth={5} />
				{Array.from({length: 10}).map((_, i) => (
					<g key={i}>
						<rect x={-60} y={BACK.t + 136 + i * 70} width={120} height={56} fill="#242833" stroke="#000" strokeWidth={2} />
						<circle cx={-44} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i) > 0.6 ? '#E4572E' : '#7BCB8A'} />
						<circle cx={-28} cy={BACK.t + 164 + i * 70} r={5} fill={rnd(i + 9) > 0.5 ? '#7BCB8A' : '#F2C14E'} />
					</g>
				))}
				<ellipse cx={0} cy={BACK.t + 480} rx={160} ry={400} fill="url(#s-glow-blue)" opacity={0.25} filter="url(#s-blur14)" />
			</g>
			<rect x={BACK.l + 10} y={BACK.t + 60} width={330} height={250} fill="#C9B28A" stroke={INK} strokeWidth={6} />
			{[
				[20, 20, '#F9E27A', 'НЕ БАГ'],
				[100, 40, '#F2A3C0', 'ДОСТУП'],
				[190, 24, '#9AD7A8', 'ЛОГИ'],
				[40, 120, '#8EC9F0', 'ПАРОЛЬ?'],
				[150, 130, '#F9E27A', 'БЭКАП'],
				[240, 110, '#F2A3C0', 'НОЛЬ'],
			].map(([sx, sy, col, t], i) => (
				<Sticky key={i} x={BACK.l + 10 + (sx as number)} y={BACK.t + 60 + (sy as number)} c={col as string} rot={(i % 3) * 3 - 3} text={t as string} />
			))}
			<path d={`M${BACK.l + 60},${BACK.t + 80} Q${BACK.l + 160},${BACK.t + 150} ${BACK.l + 262},${BACK.t + 170}`} stroke="#E4572E" strokeWidth={3} fill="none" />
			<Chair x={540} y={MEET_SEAT_Y + 4} k={1.1} c="#1F2230" />
			{/* левый монитор (код), развёрнут к Саше */}
			<g transform="translate(205 1385) scale(0.8 1) skewY(7)">
				<Monitor x={-150} y={-130} w={300} h={240} glow="#7FB8FF" screen={<CodeLines x={-150} y={-130} w={300} h={240} seed={3} />} />
			</g>
			{/* правый монитор (панель Блоккера), развёрнут к Саше */}
			<g transform="translate(925 1385) scale(0.8 1) skewY(-7)">
				<Monitor x={-150} y={-130} w={300} h={240} glow="#FFB86B" screen={<BlokkerScreen x={-150} y={-130} w={300} h={240} title="Панель администратора" />} />
			</g>
		</g>
		<rect width={W} height={H} fill="#1B2A55" opacity={0.08} style={{mixBlendMode: 'multiply'}} />
		<Atmos rays={false} />
	</g>
);

/** Стол Саши спереди: рисуется ПОСЛЕ героев, закрывает ноги. */
export const SashaDeskFront: React.FC = () => (
	<g>
		<polygon points={poly([[40, 1530], [1040, 1530], [1120, 1640], [-40, 1640]])} fill="#3B3F4B" stroke={INK} strokeWidth={8} />
		<polygon points={poly([[40, 1530], [1040, 1530], [1120, 1640], [-40, 1640]])} fill="url(#s-glass)" opacity={0.9} />
		<rect x={-40} y={1640} width={1160} height={300} fill="#2A2D36" stroke={INK} strokeWidth={8} />
		{/* ящики стола */}
		{[130, 540, 950].map((x, i) => (
			<g key={i}>
				<rect x={x - 150} y={1672} width={300} height={190} rx={8} fill="#343843" stroke={INK} strokeWidth={5} />
				<rect x={x - 40} y={1700} width={80} height={12} rx={6} fill="#14161C" />
			</g>
		))}
		{/* клавиатура и мышь */}
		<rect x={400} y={1556} width={240} height={30} rx={6} fill="#20232B" stroke={INK} strokeWidth={4} />
		{Array.from({length: 14}).map((_, i) => (
			<rect key={i} x={410 + i * 16.5} y={1562} width={12} height={8} rx={2} fill="#4A4F5C" />
		))}
		<rect x={690} y={1564} width={34} height={20} rx={9} fill="#20232B" stroke={INK} strokeWidth={4} />
		<Sticky x={120} y={1556} c="#F9E27A" rot={-4} text="НЕ БАГ" />
		<ellipse cx={540} cy={1570} rx={380} ry={20} fill="#fff" opacity={0.1} filter="url(#s-blur14)" />
	</g>
);
