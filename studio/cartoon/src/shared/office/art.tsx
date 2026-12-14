import React from 'react';
import {INK, SKIN, TEAR, ACCENT, YELLOW, bagPath, limbEnd, squircle} from '../characters/primitives';

/**
 * Графика офисной ветки («30 дней до предательства»).
 * Те же фирменные приметы: голова-блок (сквиркл), глаза-овалы, толстые брови, нет носа, тонкие
 * чёрные руки и ноги. Новое: объёмный свет сверху-слева (окно), мягкие тени, складки и швы
 * одежды, блики на волосах, румянец, зубы и язык в улыбке, рукава и брюки, ботинки с подошвой.
 */

export type HeroId = 'artem' | 'kirill' | 'maksim' | 'pavel' | 'sasha' | 'viktoria' | 'alisa' | 'lera' | 'nika' | 'zhenya';

export type OEmotion =
	| 'neutral'
	| 'happy'
	| 'sad'
	| 'shock'
	| 'determined'
	| 'sly'
	| 'talk'
	| 'cry'
	| 'flat'
	| 'awkward'
	| 'smirk'
	| 'squint'
	| 'deadpan'
	| 'sideeye'
	| 'smile';

export type OPose = 'stand' | 'sit' | 'point' | 'shrug' | 'phone' | 'cross' | 'wave' | 'handsUp' | 'chin';

type Build = {headW: number; headH: number; topW: number; botW: number; bodyH: number; legLen: number; armLen: number};
const ADULT: Build = {headW: 230, headH: 214, topW: 122, botW: 160, bodyH: 192, legLen: 178, armLen: 152};

export type HeroSpec = {
	id: HeroId;
	name: string;
	role: string;
	tag: string;
	build: Build;
	female?: boolean;
	shoes: string;
	/** цвет брюк/юбки */
	pants: string;
	/** цвет, которым окрашена реплика в субтитрах и рамка в сводках */
	color: string;
	eyeBags?: boolean;
};

export const HEROES: Record<HeroId, HeroSpec> = {
	artem: {id: 'artem', name: 'Артём', role: 'организатор', tag: 'Самоуверенный руководитель', build: {...ADULT, headH: 218, bodyH: 198}, shoes: '#3B2A22', pants: '#2A3550', color: '#3C5A9A'},
	kirill: {id: 'kirill', name: 'Кирилл', role: 'бухгалтер', tag: 'Финансовый циник', build: {...ADULT, botW: 166}, shoes: '#2A2A2E', pants: '#3A3C44', color: '#7C8087', eyeBags: true},
	maksim: {id: 'maksim', name: 'Максим', role: 'манипулятор', tag: 'Первая мафия', build: ADULT, shoes: '#E8E6E0', pants: '#202228', color: '#2B2D36'},
	pavel: {id: 'pavel', name: 'Павел', role: 'дизайнер', tag: 'Саркастичный наблюдатель', build: {...ADULT, topW: 116, headH: 208}, shoes: '#9C8468', pants: '#4D4B47', color: '#B9A585'},
	sasha: {id: 'sasha', name: 'Саша', role: 'технический специалист', tag: 'Человек, который всё знает', build: {...ADULT, bodyH: 186}, shoes: '#2E3338', pants: '#3A4A66', color: '#3E6A70', eyeBags: true},
	viktoria: {id: 'viktoria', name: 'Виктория', role: 'HR-менеджер', tag: 'Корпоративный оптимизм', build: {...ADULT, botW: 150, topW: 116}, female: true, shoes: '#C9A58A', pants: '#D8CBB8', color: '#E3CDA9'},
	alisa: {id: 'alisa', name: 'Алиса', role: 'стратег', tag: 'Вторая мафия', build: {...ADULT, botW: 146, topW: 112}, female: true, shoes: '#1B1B1F', pants: '#1B1B1F', color: '#7A1F3A'},
	lera: {id: 'lera', name: 'Лера', role: 'наблюдатель и детектив', tag: 'Главная героиня', build: {...ADULT, botW: 148, topW: 114}, female: true, shoes: '#5A4636', pants: '#46506A', color: '#7E9168'},
	nika: {id: 'nika', name: 'Ника', role: 'эмоциональная участница', tag: 'Хаотичная энергия', build: {...ADULT, headW: 236, headH: 214, bodyH: 178, legLen: 160, botW: 152, topW: 114}, female: true, shoes: '#E85A3C', pants: '#5E7FA8', color: '#F2B53B'},
	zhenya: {id: 'zhenya', name: 'Женя', role: 'Гринч', tag: 'Скрытый антагонист', build: {...ADULT, botW: 150, topW: 112, headH: 208}, female: true, shoes: '#111114', pants: '#17171B', color: '#2E7D5B'},
};

type Ctx = {hw: number; hh: number; hy: number; top: number; bodyTop: number; bodyBottom: number; topW: number; botW: number; uid: string};

/* ─────────────── общие определения: градиенты, фильтры ─────────────── */
export const OfficeDefs: React.FC = () => (
	<defs>
		<radialGradient id="o-skin" cx="0.32" cy="0.28" r="0.95">
			<stop offset="0" stopColor="#FFFEFA" />
			<stop offset="0.55" stopColor="#FFF7EA" />
			<stop offset="1" stopColor="#F3DFC9" />
		</radialGradient>
		<linearGradient id="o-body-shade" x1="0" y1="0" x2="1" y2="0.35">
			<stop offset="0" stopColor="#fff" stopOpacity="0.22" />
			<stop offset="0.45" stopColor="#fff" stopOpacity="0" />
			<stop offset="1" stopColor="#000" stopOpacity="0.3" />
		</linearGradient>
		<linearGradient id="o-body-bottom" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0.6" stopColor="#000" stopOpacity="0" />
			<stop offset="1" stopColor="#000" stopOpacity="0.22" />
		</linearGradient>
		<radialGradient id="o-blush" cx="0.5" cy="0.5" r="0.5">
			<stop offset="0" stopColor="#F28C8C" stopOpacity="0.55" />
			<stop offset="1" stopColor="#F28C8C" stopOpacity="0" />
		</radialGradient>
		<radialGradient id="o-mouth" cx="0.5" cy="0.3" r="0.8">
			<stop offset="0" stopColor="#B33A3A" />
			<stop offset="1" stopColor="#5E1414" />
		</radialGradient>
		<filter id="o-soft" x="-30%" y="-30%" width="160%" height="160%">
			<feGaussianBlur stdDeviation="9" />
		</filter>
		<filter id="o-soft-lg" x="-40%" y="-40%" width="180%" height="180%">
			<feGaussianBlur stdDeviation="22" />
		</filter>
	</defs>
);

/* ─────────────── лицо ─────────────── */
const Lash: React.FC<{x: number; y: number; s: number}> = ({x, y, s}) => <path d={`M${x + s * 13},${y - 3} q${s * 7},-2 ${s * 10},-9`} stroke={INK} strokeWidth={3.5} strokeLinecap="round" fill="none" />;

const FaceX: React.FC<{cx: number; cy: number; w: number; emotion: OEmotion; female?: boolean; eyeBags?: boolean; look?: number; blink?: boolean; speak?: number}> = ({cx, cy, w, emotion, female, eyeBags, look = 0, blink, speak}) => {
	cx = cx + look * w * 0.09;
	const ex = w * 0.17;
	const ey = cy - w * 0.02;
	const rx = w * 0.05;
	const ry = w * 0.078;
	const browY = ey - w * 0.16;
	const mouthY = cy + w * 0.22;
	const mw = w * 0.2;

	// веки: доля закрытия глаза сверху (0…1)
	const lidMap: Partial<Record<OEmotion, number>> = {squint: 0.5, deadpan: 0.42, sideeye: 0.3, smirk: 0.18, sly: 0.4, flat: 0.15};
	const lid = lidMap[emotion] ?? 0;
	const bigEyes = emotion === 'shock' ? 1.32 : emotion === 'awkward' ? 1.0 : 1;

	const eyes = [-1, 1].map((s) => {
		if (blink) return <line key={s} x1={cx + s * ex - rx * 1.4} y1={ey} x2={cx + s * ex + rx * 1.4} y2={ey} stroke={INK} strokeWidth={6} strokeLinecap="round" />;
		if (emotion === 'happy' || emotion === 'smile') {
			return (
				<g key={s}>
					<path d={`M${cx + s * ex - rx * 1.5},${ey + 5} Q${cx + s * ex},${ey - ry * 1.4} ${cx + s * ex + rx * 1.5},${ey + 5}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />
					{female && <Lash x={cx + s * ex} y={ey - 4} s={s} />}
				</g>
			);
		}
		if (emotion === 'awkward') {
			return (
				<g key={s}>
					<ellipse cx={cx + s * ex} cy={ey} rx={rx * 2.3} ry={ry * 1.55} fill="#fff" stroke={INK} strokeWidth={6} />
					<circle cx={cx + s * ex + s * 4} cy={ey + 2} r={rx * 0.85} fill={INK} />
					<circle cx={cx + s * ex + s * 4 + 4} cy={ey - 4} r={rx * 0.3} fill="#fff" />
				</g>
			);
		}
		const gx = emotion === 'sideeye' ? s * 0 + 9 : 0;
		const rrx = rx * bigEyes;
		const rry = ry * bigEyes;
		return (
			<g key={s}>
				<ellipse cx={cx + s * ex + gx} cy={ey} rx={rrx} ry={rry} fill={INK} />
				<circle cx={cx + s * ex + gx + rrx * 0.38} cy={ey - rry * 0.42} r={rrx * 0.44} fill="#fff" />
				<circle cx={cx + s * ex + gx - rrx * 0.4} cy={ey + rry * 0.45} r={rrx * 0.18} fill="#fff" opacity={0.8} />
				{lid > 0 && (
					<>
						<rect x={cx + s * ex - rrx * 1.8} y={ey - rry * 1.6} width={rrx * 3.6} height={rry * (1.6 + (lid * 2 - 1) + 0.4 - 0.4) * 0.5 + rry * lid * 1.0} fill="url(#o-skin)" />
						<line x1={cx + s * ex - rrx * 1.6} y1={ey - rry * (1 - lid * 2)} x2={cx + s * ex + rrx * 1.6} y2={ey - rry * (1 - lid * 2)} stroke={INK} strokeWidth={6} strokeLinecap="round" />
					</>
				)}
				{female && <Lash x={cx + s * ex} y={ey - rry * 0.4} s={s} />}
			</g>
		);
	});

	const brow: Record<OEmotion, [number, number]> = {
		neutral: [0, 0],
		talk: [-4, 0],
		happy: [-10, -4],
		smile: [-6, -2],
		sad: [-16, 8],
		cry: [-18, 10],
		shock: [-24, -20],
		determined: [14, -8],
		sly: [8, -4],
		flat: [2, 2],
		awkward: [-30, -24],
		smirk: [4, -6],
		squint: [12, 2],
		deadpan: [3, 3],
		sideeye: [4, -2],
	};
	const [bin, bout] = brow[emotion];
	const brows = [-1, 1].map((s) => {
		const raise = (emotion === 'smirk' || emotion === 'sly') && s === 1 ? -14 : 0;
		return (
			<line
				key={s}
				x1={cx + s * (ex - w * 0.07)}
				y1={browY + bin + raise}
				x2={cx + s * (ex + w * 0.08)}
				y2={browY + bout + raise}
				stroke={INK}
				strokeWidth={female ? 8 : 10}
				strokeLinecap="round"
			/>
		);
	});

	const teethMouth = (open: number, teeth = true) => (
		<g>
			<path d={`M${cx - mw},${mouthY - 8} Q${cx},${mouthY + mw * open} ${cx + mw},${mouthY - 8} Z`} fill="url(#o-mouth)" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
			{teeth && <path d={`M${cx - mw * 0.86},${mouthY - 5} Q${cx},${mouthY + 6} ${cx + mw * 0.86},${mouthY - 5} L${cx + mw * 0.78},${mouthY + 6} Q${cx},${mouthY + 14} ${cx - mw * 0.78},${mouthY + 6} Z`} fill="#fff" />}
			<ellipse cx={cx} cy={mouthY + mw * open * 0.5} rx={mw * 0.4} ry={mw * 0.16} fill="#E8736E" />
		</g>
	);

	const speakMouth = (o: number) => {
		if (o < 0.08) return <path d={`M${cx - mw * 0.5},${mouthY} Q${cx},${mouthY + 6} ${cx + mw * 0.5},${mouthY}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />;
		const rx2 = mw * (0.42 + 0.22 * o);
		const ry2 = mw * (0.1 + 0.42 * o);
		return (
			<g>
				<ellipse cx={cx} cy={mouthY + ry2 * 0.3} rx={rx2} ry={ry2} fill="url(#o-mouth)" stroke={INK} strokeWidth={6} />
				{o > 0.35 && <path d={`M${cx - rx2 * 0.7},${mouthY - ry2 * 0.35} Q${cx},${mouthY - ry2 * 0.1} ${cx + rx2 * 0.7},${mouthY - ry2 * 0.35} L${cx + rx2 * 0.6},${mouthY - ry2 * 0.05} Q${cx},${mouthY + ry2 * 0.05} ${cx - rx2 * 0.6},${mouthY - ry2 * 0.05} Z`} fill="#fff" />}
				{o > 0.5 && <ellipse cx={cx} cy={mouthY + ry2 * 0.75} rx={rx2 * 0.5} ry={ry2 * 0.28} fill="#E8736E" />}
			</g>
		);
	};
	const mouth = (() => {
		if (speak !== undefined) return speakMouth(speak);
		switch (emotion) {
			case 'happy':
				return teethMouth(1.3);
			case 'smile':
				return <path d={`M${cx - mw * 0.6},${mouthY - 4} Q${cx},${mouthY + 22} ${cx + mw * 0.6},${mouthY - 4}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />;
			case 'sad':
			case 'cry':
				return <path d={`M${cx - mw * 0.6},${mouthY + 10} Q${cx},${mouthY - 16} ${cx + mw * 0.6},${mouthY + 10}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />;
			case 'shock':
				return (
					<g>
						<ellipse cx={cx} cy={mouthY + 6} rx={mw * 0.4} ry={mw * 0.6} fill="url(#o-mouth)" stroke={INK} strokeWidth={6} />
						<ellipse cx={cx} cy={mouthY + 20} rx={mw * 0.22} ry={mw * 0.16} fill="#E8736E" />
					</g>
				);
			case 'talk':
				return (
					<g>
						<ellipse cx={cx} cy={mouthY} rx={mw * 0.58} ry={mw * 0.42} fill="url(#o-mouth)" stroke={INK} strokeWidth={6} />
						<path d={`M${cx - mw * 0.4},${mouthY - mw * 0.2} Q${cx},${mouthY - mw * 0.05} ${cx + mw * 0.4},${mouthY - mw * 0.2} L${cx + mw * 0.36},${mouthY - mw * 0.02} Q${cx},${mouthY + 6} ${cx - mw * 0.36},${mouthY - mw * 0.02} Z`} fill="#fff" />
						<ellipse cx={cx} cy={mouthY + mw * 0.22} rx={mw * 0.28} ry={mw * 0.12} fill="#E8736E" />
					</g>
				);
			case 'awkward':
				return <path d={`M${cx - mw * 0.5},${mouthY + 4} Q${cx},${mouthY + 18} ${cx + mw * 0.5},${mouthY + 4}`} stroke={INK} strokeWidth={6} fill="none" strokeLinecap="round" />;
			case 'flat':
			case 'determined':
			case 'deadpan':
			case 'squint':
			case 'sideeye':
				return <line x1={cx - mw * 0.5} y1={mouthY} x2={cx + mw * 0.5} y2={mouthY + (emotion === 'squint' ? 3 : 0)} stroke={INK} strokeWidth={7} strokeLinecap="round" />;
			case 'sly':
			case 'smirk':
				return (
					<g>
						<path d={`M${cx - mw * 0.55},${mouthY + 2} Q${cx},${mouthY + 12} ${cx + mw * 0.75},${mouthY - 16}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />
						<path d={`M${cx + mw * 0.82},${mouthY - 22} l6,8`} stroke={INK} strokeWidth={5} strokeLinecap="round" />
					</g>
				);
			default:
				return <path d={`M${cx - mw * 0.45},${mouthY - 2} Q${cx},${mouthY + 14} ${cx + mw * 0.45},${mouthY - 2}`} stroke={INK} strokeWidth={6} fill="none" strokeLinecap="round" />;
		}
	})();

	return (
		<g>
			{[-1, 1].map((s) => (
				<ellipse key={s} cx={cx + s * (ex + w * 0.07)} cy={ey + w * 0.14} rx={w * 0.095} ry={w * 0.06} fill="url(#o-blush)" />
			))}
			{eyeBags &&
				[-1, 1].map((s) => (
					<path key={s} d={`M${cx + s * ex - rx * 1.5},${ey + ry * 1.45} Q${cx + s * ex},${ey + ry * 2.2} ${cx + s * ex + rx * 1.5},${ey + ry * 1.45}`} stroke="#8A6F6A" strokeWidth={5} fill="none" opacity={0.6} strokeLinecap="round" />
				))}
			{eyes}
			{brows}
			{mouth}
			{(emotion === 'sad' || emotion === 'cry') && <path d={`M${cx + ex + 4},${ey + ry + 6} q-12,22 0,30 q12,-8 0,-30 Z`} fill={TEAR} stroke={INK} strokeWidth={4} />}
			{emotion === 'shock' && <path d={`M${cx + w * 0.42},${cy - w * 0.3} q-10,18 0,24 q10,-6 0,-24 Z`} fill={TEAR} stroke={INK} strokeWidth={4} />}
		</g>
	);
};

/* ─────────────── волосы ─────────────── */
/** Шапка волос с бликом и тенью у линии роста. depth — доля высоты головы. */
const Hair: React.FC<{c: Ctx; depth: number; color: string; pad?: number; waves?: number; k?: string; side?: number}> = ({c, depth, color, pad = 6, waves = 0, k = 'a', side = 0.2}) => {
	const l = -c.hw - pad;
	const r = c.hw + pad;
	const bottom = c.top + c.hh * depth;
	const sideY = c.top + c.hh * Math.min(depth + side, 0.66);
	const edge = (x: number) => {
		const base = bottom + (sideY - bottom) * Math.abs(x / r) ** 3;
		return waves > 0 ? base + 12 * Math.abs(Math.sin((Math.PI * waves * (x - l)) / (r - l))) : base;
	};
	const xs = Array.from({length: 61}).map((_, i) => r - ((r - l) * i) / 60);
	const pts = xs.map((x) => `${x.toFixed(1)},${edge(x).toFixed(1)}`);
	const clip = `M${l - 30},${c.top - 300} L${r + 30},${c.top - 300} L${r + 30},${edge(r)} L${pts.join(' L')} L${l - 30},${edge(l)} Z`;
	const id = `h-${c.uid}-${k}`;
	return (
		<g>
			<defs>
				<clipPath id={id}>
					<path d={clip} />
				</clipPath>
				<linearGradient id={`${id}-g`} gradientUnits="userSpaceOnUse" x1="0" y1={c.top} x2="0" y2={bottom + 24}>
					<stop offset="0" stopColor="#fff" stopOpacity="0.34" />
					<stop offset="0.4" stopColor="#fff" stopOpacity="0" />
					<stop offset="1" stopColor="#000" stopOpacity="0.3" />
				</linearGradient>
			</defs>
			<g clipPath={`url(#${id})`}>
				<path d={squircle(0, c.hy, c.hw * 2 + pad * 2, c.hh + pad * 2)} fill={color} stroke={INK} strokeWidth={8} />
				<path d={squircle(0, c.hy, c.hw * 2 + pad * 2, c.hh + pad * 2)} fill={`url(#${id}-g)`} />
				{/* блик от окна */}
				<path d={`M${-c.hw * 0.62},${c.top + c.hh * 0.14} Q${-c.hw * 0.2},${c.top + c.hh * 0.02} ${c.hw * 0.28},${c.top + c.hh * 0.07}`} stroke="#fff" strokeOpacity={0.4} strokeWidth={9} fill="none" strokeLinecap="round" />
			</g>
			<polyline points={pts.join(' ')} fill="none" stroke={INK} strokeWidth={6} strokeLinejoin="round" strokeLinecap="round" />
		</g>
	);
};

const Ear: React.FC<{c: Ctx; s: 1 | -1}> = ({c, s}) => <ellipse cx={s * (c.hw + 3)} cy={c.hy + c.hh * 0.04} rx={13} ry={24} fill="url(#o-skin)" stroke={INK} strokeWidth={6} />;

const backHair = (id: HeroId, c: Ctx) => {
	switch (id) {
		case 'viktoria':
			return <path d={`M${-c.hw - 14},${c.top + 40} Q${-c.hw - 34},${c.hy + c.hh * 0.62} ${-c.hw + 10},${c.hy + c.hh * 0.68} L${c.hw - 10},${c.hy + c.hh * 0.68} Q${c.hw + 34},${c.hy + c.hh * 0.62} ${c.hw + 14},${c.top + 40} Z`} fill="#8B5A3C" stroke={INK} strokeWidth={8} strokeLinejoin="round" />;
		case 'alisa':
			return <path d={`M${-c.hw - 14},${c.top + 30} L${-c.hw - 18},${c.bodyTop + 40} Q0,${c.bodyTop + 56} ${c.hw + 18},${c.bodyTop + 40} L${c.hw + 14},${c.top + 30} Z`} fill="#17141A" stroke={INK} strokeWidth={8} strokeLinejoin="round" />;
		case 'lera':
			return (
				<g>
					<circle cx={c.hw * 0.62} cy={c.hy + c.hh * 0.58} r={40} fill="#7A5236" stroke={INK} strokeWidth={8} />
					<path d={`M${c.hw * 0.62 - 18},${c.hy + c.hh * 0.58 - 6} q18,-10 36,0 M${c.hw * 0.62 - 20},${c.hy + c.hh * 0.58 + 10} q20,-8 40,0`} stroke="#4B2F1D" strokeWidth={4} fill="none" strokeLinecap="round" />
				</g>
			);
		case 'nika':
			return (
				<g>
					<path d={`M${c.hw * 0.7},${c.top + 10} Q${c.hw + 80},${c.top - 40} ${c.hw + 84},${c.hy + c.hh * 0.5} Q${c.hw + 50},${c.hy + c.hh * 0.62} ${c.hw + 30},${c.hy + c.hh * 0.3} Q${c.hw + 40},${c.hy} ${c.hw * 0.7},${c.top + 40} Z`} fill="#E9C46A" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
					<circle cx={c.hw * 0.78} cy={c.top + 8} r={14} fill="#E85A3C" stroke={INK} strokeWidth={5} />
				</g>
			);
		case 'zhenya':
			return <path d={`M${-c.hw - 16},${c.top + 40} L${-c.hw - 12},${c.hy + c.hh * 0.56} L${c.hw + 12},${c.hy + c.hh * 0.56} L${c.hw + 16},${c.top + 40} Z`} fill="#111114" stroke={INK} strokeWidth={8} strokeLinejoin="round" />;
		default:
			return null;
	}
};

const frontHair = (id: HeroId, c: Ctx) => {
	const ex = c.hw * 2 * 0.17;
	const ey = c.hy - c.hw * 2 * 0.02;
	const mw = c.hw * 2 * 0.2;
	const my = c.hy + c.hh * 0.06 + c.hw * 2 * 0.22;
	switch (id) {
		case 'artem':
			return (
				<g>
					<Ear c={c} s={-1} />
					<Ear c={c} s={1} />
					{/* ухоженная борода */}
					<defs>
						<clipPath id="artem-beard">
							<path d={squircle(0, c.hy, c.hw * 2, c.hh)} />
						</clipPath>
					</defs>
					<g clipPath="url(#artem-beard)">
						<path d={`M${-c.hw - 4},${c.hy + c.hh * 0.16} Q${-c.hw * 0.8},${c.hy + c.hh * 0.38} ${-mw * 1.4},${my + 4} Q0,${my - 8} ${mw * 1.4},${my + 4} Q${c.hw * 0.8},${c.hy + c.hh * 0.38} ${c.hw + 4},${c.hy + c.hh * 0.16} L${c.hw + 4},${c.hy + c.hh} L${-c.hw - 4},${c.hy + c.hh} Z`} fill="#3A2A1E" opacity={0.42} />
					</g>
					<Hair c={c} depth={0.2} color="#3A2A1E" pad={5} />
					<path d={`M${-c.hw * 0.68},${c.top + 26} Q${-c.hw * 0.4},${c.top - 36} ${c.hw * 0.16},${c.top - 26} Q${c.hw * 0.62},${c.top - 22} ${c.hw * 0.7},${c.top + 28}`} fill="#3A2A1E" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
					<path d={`M${-c.hw * 0.4},${c.top - 10} Q${-c.hw * 0.05},${c.top - 26} ${c.hw * 0.3},${c.top - 14}`} stroke="#fff" strokeOpacity={0.38} strokeWidth={8} fill="none" strokeLinecap="round" />
				</g>
			);
		case 'kirill':
			return (
				<g>
					<Ear c={c} s={-1} />
					<Ear c={c} s={1} />
					<Hair c={c} depth={0.15} color="#5A4A3A" pad={4} side={0.1} />
					{[-1, 1].map((s) => (
						<rect key={s} x={s * ex - 36} y={ey - 30} width={72} height={60} rx={14} fill="#CFE8F5" fillOpacity={0.28} stroke={INK} strokeWidth={7} />
					))}
					<line x1={-ex + 36} y1={ey - 6} x2={ex - 36} y2={ey - 6} stroke={INK} strokeWidth={6} />
					{[-1, 1].map((s) => (
						<line key={`t${s}`} x1={s * (ex + 36)} y1={ey - 6} x2={s * (c.hw + 2)} y2={ey - 10} stroke={INK} strokeWidth={5} />
					))}
					{[-1, 1].map((s) => (
						<path key={`g${s}`} d={`M${s * ex - 28},${ey - 22} l20,-4`} stroke="#fff" strokeWidth={5} strokeLinecap="round" opacity={0.8} />
					))}
				</g>
			);
		case 'maksim':
			return (
				<g>
					<Ear c={c} s={-1} />
					<Ear c={c} s={1} />
					<Hair c={c} depth={0.2} color="#1C1A1F" pad={5} />
					<path d={`M${-c.hw * 0.7},${c.top + 28} Q${-c.hw * 0.5},${c.top - 44} ${c.hw * 0.1},${c.top - 34} Q${c.hw * 0.75},${c.top - 36} ${c.hw * 0.72},${c.top + 30}`} fill="#1C1A1F" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
					<path d={`M${-c.hw * 0.46},${c.top - 8} Q${-c.hw * 0.1},${c.top - 28} ${c.hw * 0.34},${c.top - 14}`} stroke="#8E94B0" strokeOpacity={0.5} strokeWidth={8} fill="none" strokeLinecap="round" />
					{Array.from({length: 40}).map((_, i) => {
						const t = i / 39;
						const x = -c.hw * 0.55 + t * c.hw * 1.1;
						const y = my + 28 - Math.cos((t - 0.5) * Math.PI) * 6 + Math.sin(i * 2.7) * 9;
						return <circle key={i} cx={x} cy={y} r={2.4} fill={INK} opacity={0.35} />;
					})}
				</g>
			);
		case 'pavel':
			return (
				<g>
					<Ear c={c} s={-1} />
					<Ear c={c} s={1} />
					<Hair c={c} depth={0.14} color="#C79A62" pad={4} side={0.05} />
					<path d={`M${-c.hw * 0.74},${c.top + 20} Q${-c.hw * 0.5},${c.top - 52} ${c.hw * 0.05},${c.top - 38} Q${c.hw * 0.48},${c.top - 52} ${c.hw * 0.78},${c.top + 14} Q${c.hw * 0.3},${c.top - 8} ${-c.hw * 0.1},${c.top + 40} Q${-c.hw * 0.3},${c.top + 6} ${-c.hw * 0.74},${c.top + 20} Z`} fill="#C79A62" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
					<path d={`M${-c.hw * 0.4},${c.top - 6} Q${-c.hw * 0.05},${c.top - 30} ${c.hw * 0.3},${c.top - 14}`} stroke="#fff" strokeOpacity={0.45} strokeWidth={8} fill="none" strokeLinecap="round" />
					{[-1, 1].map((s) => (
						<circle key={s} cx={s * ex} cy={ey} r={30} fill="#CFE8F5" fillOpacity={0.2} stroke={INK} strokeWidth={4.5} />
					))}
					<path d={`M${-ex + 30},${ey - 4} Q0,${ey - 14} ${ex - 30},${ey - 4}`} stroke={INK} strokeWidth={4.5} fill="none" />
				</g>
			);
		case 'sasha':
			return (
				<g>
					<Ear c={c} s={-1} />
					<Ear c={c} s={1} />
					<Hair c={c} depth={0.17} color="#2C2622" pad={5} side={0.12} />
					<path d={`M${-c.hw * 0.5},${c.top + 14} l16,-22 l18,20 l18,-24 l18,22`} fill="#2C2622" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
					{/* наушники на шее — дужка поверх головы */}
					<path d={`M${-c.hw - 6},${c.hy + 6} Q${-c.hw - 10},${c.top - 22} 0,${c.top - 20} Q${c.hw + 10},${c.top - 22} ${c.hw + 6},${c.hy + 6}`} stroke="#22262B" strokeWidth={9} fill="none" strokeLinecap="round" opacity={0} />
				</g>
			);
		case 'viktoria':
			return (
				<g>
					<Hair c={c} depth={0.26} color="#8B5A3C" pad={8} side={0.34} waves={0} />
					<path d={`M${c.hw * 0.1},${c.top + 6} Q${c.hw * 0.5},${c.top + c.hh * 0.2} ${c.hw * 0.4},${c.top + c.hh * 0.36}`} stroke={INK} strokeWidth={5} fill="none" opacity={0.5} strokeLinecap="round" />
					{[-1, 1].map((s) => (
						<circle key={s} cx={s * (c.hw - 2)} cy={c.hy + c.hh * 0.12} r={7} fill="#F5D88A" stroke={INK} strokeWidth={3} />
					))}
				</g>
			);
		case 'alisa':
			return (
				<g>
					<Hair c={c} depth={0.28} color="#17141A" pad={8} side={0.4} />
					<path d={`M${-c.hw * 0.1},${c.top + 4} Q${-c.hw * 0.7},${c.top + c.hh * 0.18} ${-c.hw * 0.9},${c.top + c.hh * 0.5}`} stroke="#fff" strokeOpacity={0.22} strokeWidth={7} fill="none" strokeLinecap="round" />
					{[-1, 1].map((s) => (
						<circle key={s} cx={s * (c.hw - 1)} cy={c.hy + c.hh * 0.16} r={6} fill="#D9D9DE" stroke={INK} strokeWidth={3} />
					))}
				</g>
			);
		case 'lera':
			return (
				<g>
					<Hair c={c} depth={0.28} color="#7A5236" pad={6} side={0.22} />
					<path d={`M${-c.hw * 0.4},${c.top + 6} Q${-c.hw * 0.1},${c.top + c.hh * 0.25} ${c.hw * 0.5},${c.top + c.hh * 0.22}`} stroke={INK} strokeWidth={5} fill="none" opacity={0.5} strokeLinecap="round" />
					<path d={`M${-c.hw * 0.62},${c.top + 14} Q${-c.hw * 0.2},${c.top + 2} ${c.hw * 0.3},${c.top + 8}`} stroke="#fff" strokeOpacity={0.35} strokeWidth={8} fill="none" strokeLinecap="round" />
				</g>
			);
		case 'nika':
			return (
				<g>
					<Hair c={c} depth={0.3} color="#E9C46A" pad={6} side={0.18} waves={5} />
					<path d={`M${-c.hw * 0.4},${c.top + 4} Q${-c.hw * 0.1},${c.top - 10} ${c.hw * 0.4},${c.top + 4}`} stroke="#fff" strokeOpacity={0.5} strokeWidth={8} fill="none" strokeLinecap="round" />
				</g>
			);
		case 'zhenya':
			return (
				<g>
					<Hair c={c} depth={0.33} color="#111114" pad={9} side={0.38} />
					<path d={`M${-c.hw - 4},${c.top + c.hh * 0.34} L${c.hw + 4},${c.top + c.hh * 0.31}`} stroke={INK} strokeWidth={7} />
					<path d={`M${-c.hw * 0.5},${c.top + 10} Q${-c.hw * 0.1},${c.top + 2} ${c.hw * 0.3},${c.top + 8}`} stroke="#8E94B0" strokeOpacity={0.5} strokeWidth={8} fill="none" strokeLinecap="round" />
					<circle cx={c.hw - 2} cy={c.hy + c.hh * 0.16} r={6} fill="#2E7D5B" stroke={INK} strokeWidth={3} />
				</g>
			);
	}
};

/* ─────────────── одежда ─────────────── */
const folds = (c: Ctx, n = 3, color = '#000', o = 0.14) =>
	Array.from({length: n}).map((_, i) => (
		<path key={i} d={`M${-c.botW * 0.34 + i * c.botW * 0.3},${c.bodyTop + 100 + (i % 2) * 14} q14,26 6,58`} stroke={color} strokeOpacity={o} strokeWidth={5} fill="none" strokeLinecap="round" />
	));

type Cloth = {main: string; details: (c: Ctx) => React.ReactNode};

const CLOTH: Record<HeroId, Cloth> = {
	artem: {
		main: '#31406A',
		details: (c) => (
			<g>
				{/* белая рубашка в вырезе пиджака */}
				<path d={`M${-24},${c.bodyTop - 2} L${24},${c.bodyTop - 2} L${12},${c.bodyTop + 120} L${-12},${c.bodyTop + 120} Z`} fill="#F7F5F0" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${-24},${c.bodyTop - 2} L0,${c.bodyTop + 34} L${-8},${c.bodyTop + 6} Z`} fill="#fff" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
				<path d={`M${24},${c.bodyTop - 2} L0,${c.bodyTop + 34} L${8},${c.bodyTop + 6} Z`} fill="#fff" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
				{/* лацканы */}
				<path d={`M${-c.topW * 0.46},${c.bodyTop} L${-24},${c.bodyTop - 2} L${-8},${c.bodyTop + 70} L${-34},${c.bodyTop + 120} L${-c.botW * 0.14},${c.bodyBottom - 30} Z`} fill="#3A4B7C" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${c.topW * 0.46},${c.bodyTop} L${24},${c.bodyTop - 2} L${8},${c.bodyTop + 70} L${34},${c.bodyTop + 120} L${c.botW * 0.14},${c.bodyBottom - 30} Z`} fill="#3A4B7C" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<circle cx={0} cy={c.bodyTop + 126} r={5} fill="#E7C46A" stroke={INK} strokeWidth={3} />
				<path d={`M${c.topW * 0.2},${c.bodyTop + 62} l24,-4 l2,14 l-24,3 Z`} fill="#F7F5F0" stroke={INK} strokeWidth={3} />
				{folds(c, 3, '#000', 0.16)}
			</g>
		),
	},
	kirill: {
		main: '#7C8087',
		details: (c) => (
			<g>
				{/* воротник рубашки */}
				<path d={`M${-30},${c.bodyTop - 4} L0,${c.bodyTop + 30} L${30},${c.bodyTop - 4} Z`} fill="#E9EDF2" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${-24},${c.bodyTop + 8} Q0,${c.bodyTop + 40} ${24},${c.bodyTop + 8}`} stroke={INK} strokeWidth={5} fill="none" />
				{/* вязка свитера */}
				{Array.from({length: 9}).map((_, i) => (
					<line key={i} x1={-c.botW * 0.4 + i * c.botW * 0.1} y1={c.bodyBottom - 34} x2={-c.botW * 0.4 + i * c.botW * 0.1} y2={c.bodyBottom - 8} stroke="#000" strokeOpacity={0.18} strokeWidth={4} />
				))}
				<path d={`M${-c.botW * 0.34},${c.bodyTop + 70} l${c.botW * 0.68},0`} stroke="#000" strokeOpacity={0.1} strokeWidth={4} />
				{folds(c, 3)}
			</g>
		),
	},
	maksim: {
		main: '#23252E',
		details: (c) => (
			<g>
				{/* футболка под расстёгнутой тёмной рубашкой */}
				<path d={`M${-34},${c.bodyTop - 2} Q0,${c.bodyTop + 40} ${34},${c.bodyTop - 2} L${20},${c.bodyBottom - 10} L${-20},${c.bodyBottom - 10} Z`} fill="#16171C" stroke={INK} strokeWidth={5} />
				<path d={`M${-c.topW * 0.46},${c.bodyTop} L${-34},${c.bodyTop - 2} L${-24},${c.bodyBottom - 10} L${-c.botW * 0.46},${c.bodyBottom - 10} Z`} fill="#2F4452" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${c.topW * 0.46},${c.bodyTop} L${34},${c.bodyTop - 2} L${24},${c.bodyBottom - 10} L${c.botW * 0.46},${c.bodyBottom - 10} Z`} fill="#2F4452" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${-c.botW * 0.34},${c.bodyTop + 70} l8,40 M${c.botW * 0.34},${c.bodyTop + 70} l-8,40`} stroke="#fff" strokeOpacity={0.12} strokeWidth={5} strokeLinecap="round" />
				{folds(c, 3, '#000', 0.2)}
			</g>
		),
	},
	pavel: {
		main: '#CBBBA0',
		details: (c) => (
			<g>
				<path d={`M${-34},${c.bodyTop - 4} L0,${c.bodyTop + 24} L${34},${c.bodyTop - 4} L${c.topW * 0.4},${c.bodyTop + 36} L${-c.topW * 0.4},${c.bodyTop + 36} Z`} fill="#F4EFE4" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				{/* свитер поверх рубашки: «лесенка» низа и рубашка выглядывает из-под него */}
				<rect x={-c.botW * 0.47} y={c.bodyBottom - 22} width={c.botW * 0.94} height={20} fill="#F4EFE4" stroke={INK} strokeWidth={4} />
				<path d={`M${-c.botW * 0.36},${c.bodyTop + 76} q${c.botW * 0.18},-12 ${c.botW * 0.36},0 t${c.botW * 0.36},0`} stroke="#8C7A5C" strokeWidth={5} fill="none" opacity={0.6} />
				<path d={`M${-c.botW * 0.36},${c.bodyTop + 110} q${c.botW * 0.18},-12 ${c.botW * 0.36},0 t${c.botW * 0.36},0`} stroke="#8C7A5C" strokeWidth={5} fill="none" opacity={0.45} />
				{folds(c, 3)}
			</g>
		),
	},
	sasha: {
		main: '#3E6A70',
		details: (c) => (
			<g>
				{/* капюшон */}
				<path d={`M${-c.topW * 0.58},${c.bodyTop + 22} Q0,${c.bodyTop + 66} ${c.topW * 0.58},${c.bodyTop + 22} L${c.topW * 0.5},${c.bodyTop - 4} L${-c.topW * 0.5},${c.bodyTop - 4} Z`} fill="#325A60" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
				<g stroke={INK} strokeWidth={4} strokeLinecap="round">
					<line x1={-14} y1={c.bodyTop + 40} x2={-18} y2={c.bodyTop + 90} />
					<line x1={14} y1={c.bodyTop + 40} x2={18} y2={c.bodyTop + 90} />
				</g>
				<path d={`M${-c.botW * 0.3},${c.bodyBottom - 22} L${-c.botW * 0.22},${c.bodyBottom - 76} L${c.botW * 0.22},${c.bodyBottom - 76} L${c.botW * 0.3},${c.bodyBottom - 22}`} fill="#325A60" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				{/* наушники на шее */}
				<path d={`M${-c.topW * 0.5},${c.bodyTop + 8} Q0,${c.bodyTop + 74} ${c.topW * 0.5},${c.bodyTop + 8}`} stroke="#1F2328" strokeWidth={10} fill="none" strokeLinecap="round" />
				<rect x={-c.topW * 0.58} y={c.bodyTop + 2} width={20} height={32} rx={8} fill="#1F2328" stroke={INK} strokeWidth={4} />
				<rect x={c.topW * 0.58 - 20} y={c.bodyTop + 2} width={20} height={32} rx={8} fill="#1F2328" stroke={INK} strokeWidth={4} />
				{folds(c, 3)}
			</g>
		),
	},
	viktoria: {
		main: '#EADBC2',
		details: (c) => (
			<g>
				<path d={`M${-26},${c.bodyTop - 2} L${26},${c.bodyTop - 2} L${14},${c.bodyTop + 90} L${-14},${c.bodyTop + 90} Z`} fill="#F7E3E1" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${-c.topW * 0.46},${c.bodyTop} L${-26},${c.bodyTop - 2} L${-6},${c.bodyTop + 80} L${-c.botW * 0.12},${c.bodyBottom - 14} L${-c.botW * 0.46},${c.bodyBottom - 14} Z`} fill="#F3E7D2" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${c.topW * 0.46},${c.bodyTop} L${26},${c.bodyTop - 2} L${6},${c.bodyTop + 80} L${c.botW * 0.12},${c.bodyBottom - 14} L${c.botW * 0.46},${c.bodyBottom - 14} Z`} fill="#F3E7D2" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				{/* бейдж на шнурке */}
				<path d={`M${-22},${c.bodyTop} L${-6},${c.bodyTop + 84} M${22},${c.bodyTop} L${6},${c.bodyTop + 84}`} stroke="#E4572E" strokeWidth={4} fill="none" />
				<rect x={-18} y={c.bodyTop + 82} width={36} height={46} rx={6} fill="#fff" stroke={INK} strokeWidth={4} />
				<rect x={-10} y={c.bodyTop + 90} width={20} height={14} rx={3} fill="#E4572E" />
				<circle cx={c.topW * 0.32} cy={c.bodyTop + 44} r={7} fill="#F2C14E" stroke={INK} strokeWidth={3} />
				{folds(c, 2)}
			</g>
		),
	},
	alisa: {
		main: '#6E1F34',
		details: (c) => (
			<g>
				<path d={`M${-c.topW * 0.4},${c.bodyTop - 2} Q0,${c.bodyTop + 40} ${c.topW * 0.4},${c.bodyTop - 2}`} fill="#F1D9C4" stroke={INK} strokeWidth={5} />
				<path d={`M${-c.topW * 0.34},${c.bodyTop + 2} Q0,${c.bodyTop + 52} ${c.topW * 0.34},${c.bodyTop + 2}`} stroke="#D9D9DE" strokeWidth={3} fill="none" />
				<circle cx={0} cy={c.bodyTop + 50} r={5} fill="#D9D9DE" stroke={INK} strokeWidth={2.5} />
				<path d={`M${-c.botW * 0.3},${c.bodyTop + 80} q10,40 -6,80 M${c.botW * 0.28},${c.bodyTop + 84} q-8,36 6,72`} stroke="#000" strokeOpacity={0.22} strokeWidth={5} fill="none" strokeLinecap="round" />
				{folds(c, 3, '#000', 0.2)}
			</g>
		),
	},
	lera: {
		main: '#83966B',
		details: (c) => (
			<g>
				{/* белая футболка в вырезе кардигана */}
				<path d={`M${-30},${c.bodyTop - 2} Q0,${c.bodyTop + 36} ${30},${c.bodyTop - 2} L${18},${c.bodyBottom - 10} L${-18},${c.bodyBottom - 10} Z`} fill="#F5F2EA" stroke={INK} strokeWidth={5} />
				<path d={`M${-c.topW * 0.46},${c.bodyTop} L${-30},${c.bodyTop - 2} L${-20},${c.bodyBottom - 10} L${-c.botW * 0.46},${c.bodyBottom - 10} Z`} fill="#8EA277" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${c.topW * 0.46},${c.bodyTop} L${30},${c.bodyTop - 2} L${20},${c.bodyBottom - 10} L${c.botW * 0.46},${c.bodyBottom - 10} Z`} fill="#8EA277" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				{[0, 1, 2].map((i) => (
					<circle key={i} cx={-24} cy={c.bodyTop + 56 + i * 36} r={5} fill="#E9EDDD" stroke={INK} strokeWidth={3} />
				))}
				<path d={`M${c.botW * 0.18},${c.bodyTop + 88} l${c.botW * 0.2},0 l0,${40} l${-c.botW * 0.2},0 Z`} fill="#8EA277" stroke={INK} strokeWidth={4} />
				{folds(c, 2)}
			</g>
		),
	},
	nika: {
		main: '#F2B53B',
		details: (c) => (
			<g>
				<path d={`M${-30},${c.bodyTop - 2} Q0,${c.bodyTop + 30} ${30},${c.bodyTop - 2}`} fill="#E09A21" stroke={INK} strokeWidth={5} />
				{/* зимний узор: снежинки */}
				{[
					[-34, 72],
					[26, 96],
					[-8, 130],
					[40, 142],
					[-44, 148],
				].map(([x, y], i) => (
					<g key={i} stroke="#fff" strokeWidth={4} strokeLinecap="round" opacity={0.9}>
						<line x1={x - 9} y1={c.bodyTop + y} x2={x + 9} y2={c.bodyTop + y} />
						<line x1={x} y1={c.bodyTop + y - 9} x2={x} y2={c.bodyTop + y + 9} />
						<line x1={x - 6} y1={c.bodyTop + y - 6} x2={x + 6} y2={c.bodyTop + y + 6} />
						<line x1={x + 6} y1={c.bodyTop + y - 6} x2={x - 6} y2={c.bodyTop + y + 6} />
					</g>
				))}
				<rect x={-c.botW * 0.47} y={c.bodyBottom - 22} width={c.botW * 0.94} height={18} fill="#E09A21" />
				{folds(c, 2, '#000', 0.12)}
			</g>
		),
	},
	zhenya: {
		main: '#141418',
		details: (c) => (
			<g>
				{/* водолазка + тёмный жакет */}
				<rect x={-c.topW * 0.3} y={c.bodyTop - 14} width={c.topW * 0.6} height={34} rx={14} fill="#1E1E24" stroke={INK} strokeWidth={5} />
				<path d={`M${-c.topW * 0.46},${c.bodyTop} L${-30},${c.bodyTop + 10} L${-12},${c.bodyTop + 100} L${-c.botW * 0.12},${c.bodyBottom - 14} L${-c.botW * 0.46},${c.bodyBottom - 14} Z`} fill="#2D2D34" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${c.topW * 0.46},${c.bodyTop} L${30},${c.bodyTop + 10} L${12},${c.bodyTop + 100} L${c.botW * 0.12},${c.bodyBottom - 14} L${c.botW * 0.46},${c.bodyBottom - 14} Z`} fill="#2D2D34" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				<path d={`M${-c.topW * 0.4},${c.bodyTop + 14} l16,10 M${c.topW * 0.4},${c.bodyTop + 14} l-16,10`} stroke="#6B6B76" strokeWidth={3} opacity={0.7} />
				<path d={`M${-c.botW * 0.3},${c.bodyBottom - 50} l${c.botW * 0.18},0`} stroke="#fff" strokeOpacity={0.15} strokeWidth={4} />
				{folds(c, 2, '#fff', 0.1)}
			</g>
		),
	},
};

/** Рукав или штанина: цветная полоса поверх тонкой чёрной «палочки». */
const Limb: React.FC<{x: number; y: number; len: number; angle: number; bend?: number; sleeve?: string; share?: number; sleeveW?: number}> = ({x, y, len, angle, bend = 8, sleeve, share = 0.6, sleeveW = 26}) => {
	const end = limbEnd(x, y, len, angle);
	const a = (angle * Math.PI) / 180;
	const mx = (x + end.x) / 2 + Math.cos(a) * bend;
	const my = (y + end.y) / 2 - Math.sin(a) * bend;
	// точка кривой Безье при t = share
	const t = share;
	const bx = (1 - t) * (1 - t) * x + 2 * (1 - t) * t * mx + t * t * end.x;
	const by = (1 - t) * (1 - t) * y + 2 * (1 - t) * t * my + t * t * end.y;
	// ctrl для части кривой [0, t]
	const cx1 = x + (mx - x) * t;
	const cy1 = y + (my - y) * t;
	const full = `M${x},${y} Q${mx},${my} ${end.x},${end.y}`;
	const part = `M${x},${y} Q${cx1},${cy1} ${bx},${by}`;
	return (
		<g>
			<path d={full} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />
			{sleeve && (
				<>
					<path d={part} stroke={INK} strokeWidth={sleeveW + 9} fill="none" strokeLinecap="round" />
					<path d={part} stroke={sleeve} strokeWidth={sleeveW} fill="none" strokeLinecap="round" />
					<path d={part} stroke="#000" strokeOpacity={0.12} strokeWidth={sleeveW * 0.45} fill="none" strokeLinecap="round" transform="translate(5 4)" />
				</>
			)}
		</g>
	);
};

const SHOE_SOLE: Record<HeroId, string> = {artem: '#1C1410', kirill: '#111', maksim: '#B9B6AE', pavel: '#6E5B44', sasha: '#111', viktoria: '#9C7A60', alisa: '#000', lera: '#3B2A20', nika: '#B53A22', zhenya: '#000'};

const Shoe: React.FC<{x: number; y: number; dir: 1 | -1; color: string; sole: string}> = ({x, y, dir, color, sole}) => {
	const w = 50;
	const h = 28;
	const d = `M${x - dir * w * 0.35},${y} Q${x - dir * w * 0.45},${y - h} ${x + dir * w * 0.1},${y - h} Q${x + dir * w * 0.78},${y - h * 0.9} ${x + dir * w * 0.72},${y} Z`;
	return (
		<g>
			<path d={d} fill={color} stroke={INK} strokeWidth={5} strokeLinejoin="round" />
			<path d={`M${x - dir * w * 0.36},${y - 5} L${x + dir * w * 0.72},${y - 5}`} stroke={sole} strokeWidth={7} strokeLinecap="round" />
			<path d={`M${x - dir * 2},${y - h + 7} q${dir * 18},-2 ${dir * 26},8`} stroke="#fff" strokeOpacity={0.4} strokeWidth={4} fill="none" strokeLinecap="round" />
		</g>
	);
};

const POSES: Record<OPose, {arms: [number, number]; armLen?: number; legs: [number, number]; legLen?: number}> = {
	stand: {arms: [-14, 14], legs: [-6, 6]},
	wave: {arms: [-14, 150], legs: [-6, 6]},
	handsUp: {arms: [-150, 150], legs: [-12, 12]},
	point: {arms: [-14, 92], legs: [-6, 6]},
	phone: {arms: [28, -28], armLen: 0.78, legs: [-5, 5]},
	shrug: {arms: [-68, 68], armLen: 0.8, legs: [-6, 6]},
	sit: {arms: [-24, 24], armLen: 0.85, legs: [-22, 22], legLen: 0.5},
	cross: {arms: [60, -60], armLen: 0.62, legs: [-6, 6]},
	chin: {arms: [-12, 150], armLen: 0.62, legs: [-6, 6]},
};

export type HeroProps = {
	id: HeroId;
	emotion?: OEmotion;
	pose?: OPose;
	x?: number;
	y?: number;
	scale?: number;
	flip?: boolean;
	blink?: boolean;
	look?: number;
	shadow?: boolean;
	/** что в руке: телефон, блокнот Леры, кружка, папка, ноутбук */
	holding?: 'phone' | 'notebook' | 'mug' | 'folder' | 'none';
	/** открытие рта 0…1 при разговоре; глаза и брови при этом не меняются */
	speak?: number;
};

export const Hero: React.FC<HeroProps> = ({id, emotion = 'neutral', pose = 'stand', x = 0, y = 0, scale = 1, flip = false, blink = false, look = 0, shadow = true, holding = 'none', speak}) => {
	const spec = HEROES[id];
	const b = spec.build;
	const sitting = pose === 'sit';
	const hipY = sitting ? 0 : -b.legLen;
	const bodyBottom = hipY + 10;
	const bodyTop = bodyBottom - b.bodyH;
	const hy = bodyTop - b.headH * 0.36;
	const c: Ctx = {hw: b.headW / 2, hh: b.headH, hy, top: hy - b.headH / 2, bodyTop, bodyBottom, topW: b.topW, botW: b.botW, uid: id};
	const p = POSES[pose];
	const cloth = CLOTH[id];
	const armLen = b.armLen * (p.armLen ?? 1);
	const sh = bodyTop + 34;
	const shoulders: [number, number][] = [
		[-b.topW * 0.46, sh],
		[b.topW * 0.46, sh],
	];
	const hips: [number, number][] = [
		[-b.botW * 0.18, hipY],
		[b.botW * 0.18, hipY],
	];
	const hands = shoulders.map(([sx, sy], i) => limbEnd(sx, sy, armLen, p.arms[i]));
	const legLen = b.legLen * (p.legLen ?? 1);
	const feet = hips.map(([hx, hpy], i) => limbEnd(hx, hpy, legLen, p.legs[i]));
	const sleeveColor = (() => {
		switch (id) {
			case 'artem':
				return '#31406A';
			case 'viktoria':
				return '#EADBC2';
			case 'zhenya':
				return '#2D2D34';
			case 'maksim':
				return '#2F4452';
			case 'lera':
				return '#83966B';
			case 'kirill':
				return '#7C8087';
			case 'pavel':
				return '#CBBBA0';
			case 'sasha':
				return '#3E6A70';
			case 'alisa':
				return '#6E1F34';
			case 'nika':
				return '#F2B53B';
		}
	})();
	const longSleeve = true;
	const crossing = pose === 'cross';
	return (
		<g transform={`translate(${x} ${y}) scale(${flip ? -scale : scale} ${scale})`}>
			{shadow && !sitting && (
				<>
					<ellipse cx={14} cy={6} rx={b.botW * 0.78} ry={18} fill="#000" opacity={0.28} filter="url(#o-soft)" />
					<ellipse cx={0} cy={3} rx={b.botW * 0.55} ry={9} fill="#000" opacity={0.25} />
				</>
			)}
			{backHair(id, c)}
			{hips.map(([hx, hpy], i) => (
				<Limb key={`l${i}`} x={hx} y={hpy} len={legLen} angle={p.legs[i]} bend={4} sleeve={spec.pants} share={sitting ? 0.9 : 0.7} sleeveW={30} />
			))}
			{feet.map((f, i) => (
				<Shoe key={`s${i}`} x={f.x} y={f.y} dir={i === 0 ? -1 : 1} color={spec.shoes} sole={SHOE_SOLE[id]} />
			))}
			{!crossing && pose !== 'phone' && shoulders.map(([sx, sy], i) => <Limb key={`a${i}`} x={sx} y={sy} len={armLen} angle={p.arms[i]} bend={i === 0 ? 10 : -10} sleeve={longSleeve ? sleeveColor : undefined} share={0.66} sleeveW={24} />)}
			<path d={bagPath(bodyTop, bodyBottom, b.topW, b.botW)} fill={cloth.main} stroke={INK} strokeWidth={8} strokeLinejoin="round" />
			<path d={bagPath(bodyTop, bodyBottom, b.topW, b.botW)} fill="url(#o-body-shade)" />
			{cloth.details(c)}
			<path d={bagPath(bodyTop, bodyBottom, b.topW, b.botW)} fill="url(#o-body-bottom)" />
			<path d={bagPath(bodyTop, bodyBottom, b.topW, b.botW)} fill="none" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
			{/* тень от головы на груди */}
			<ellipse cx={6} cy={bodyTop + 14} rx={b.topW * 0.5} ry={26} fill="#000" opacity={0.2} filter="url(#o-soft)" />
			{id === 'artem' && (
				<g>
					{/* часы на левом запястье */}
					<rect x={hands[0].x - 16} y={hands[0].y - 36} width={32} height={22} rx={7} fill="#D9B45A" stroke={INK} strokeWidth={4} />
					<circle cx={hands[0].x} cy={hands[0].y - 25} r={7} fill="#fff" stroke={INK} strokeWidth={2.5} />
				</g>
			)}
			{(crossing || pose === 'phone') && shoulders.map(([sx, sy], i) => {
				const tx = crossing ? (i === 0 ? b.topW * 0.34 : -b.topW * 0.34) : i === 0 ? -30 : 30;
				const ty = crossing ? bodyTop + 112 + i * 14 : bodyTop + 130;
				return (
					<g key={`ca${i}`}>
						<path d={`M${sx},${sy} Q${(sx + tx) / 2 + (i === 0 ? -16 : 16)},${(sy + ty) / 2 + 16} ${tx},${ty}`} stroke={INK} strokeWidth={30} fill="none" strokeLinecap="round" />
						<path d={`M${sx},${sy} Q${(sx + tx) / 2 + (i === 0 ? -16 : 16)},${(sy + ty) / 2 + 16} ${tx},${ty}`} stroke={sleeveColor} strokeWidth={21} fill="none" strokeLinecap="round" />
						<circle cx={tx} cy={ty} r={12} fill={INK} />
					</g>
				);
			})}
			{pose !== 'phone' && !crossing && hands.map((h, i) => <circle key={`h${i}`} cx={h.x} cy={h.y} r={12} fill={INK} />)}
			{/* голова */}
			<path d={squircle(0, hy, b.headW, b.headH)} fill="url(#o-skin)" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
			<path d={squircle(0, hy, b.headW - 30, b.headH - 30)} fill="none" stroke="#000" strokeOpacity={0.04} strokeWidth={14} strokeLinecap="round" transform={`translate(6 6)`} />
			<FaceX cx={0} cy={hy + b.headH * 0.06} w={b.headW} emotion={emotion} female={spec.female} eyeBags={spec.eyeBags} blink={blink} look={look} speak={speak} />
			{frontHair(id, c)}
			{/* что в руках (поза phone) */}
			{pose === 'phone' && holding !== 'none' && (
				<g>
					{holding === 'phone' && (
						<>
							<rect x={-30} y={bodyTop + 70} width={60} height={96} rx={12} fill="#141311" stroke={INK} strokeWidth={5} />
							<rect x={-24} y={bodyTop + 78} width={48} height={78} rx={7} fill={ACCENT} opacity={0.9} />
						</>
					)}
					{holding === 'notebook' && (
						<>
							<rect x={-36} y={bodyTop + 70} width={72} height={96} rx={8} fill={ACCENT} stroke={INK} strokeWidth={5} />
							<rect x={-36} y={bodyTop + 70} width={12} height={96} rx={4} fill="#B8391A" />
							<line x1={-10} y1={bodyTop + 96} x2={22} y2={bodyTop + 96} stroke="#fff" strokeOpacity={0.7} strokeWidth={4} />
							<line x1={-10} y1={bodyTop + 114} x2={18} y2={bodyTop + 114} stroke="#fff" strokeOpacity={0.5} strokeWidth={4} />
						</>
					)}
					{holding === 'mug' && (
						<>
							<rect x={-28} y={bodyTop + 92} width={56} height={62} rx={10} fill="#fff" stroke={INK} strokeWidth={6} />
							<path d={`M28,${bodyTop + 104} q22,4 16,28 q-4,10 -16,8`} stroke={INK} strokeWidth={6} fill="none" />
							<path d={`M-10,${bodyTop + 82} q-8,-14 0,-24 M8,${bodyTop + 84} q-8,-14 0,-24`} stroke="#fff" strokeWidth={4} fill="none" opacity={0.7} strokeLinecap="round" />
						</>
					)}
					{holding === 'folder' && (
						<>
							<rect x={-42} y={bodyTop + 72} width={84} height={100} rx={6} fill="#D9B46A" stroke={INK} strokeWidth={5} />
							<rect x={-42} y={bodyTop + 62} width={34} height={14} rx={4} fill="#D9B46A" stroke={INK} strokeWidth={4} />
						</>
					)}
					{[-30, 30].map((hx, i) => (
						<circle key={i} cx={hx} cy={bodyTop + 130} r={12} fill={INK} />
					))}
				</g>
			)}
		</g>
	);
};

export {ACCENT, INK, SKIN, YELLOW};
