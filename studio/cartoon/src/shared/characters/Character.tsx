import React from 'react';
import {staticFile} from 'remotion';
import {Emotion, Face, Hand, INK, Limb, OUTLINE, SKIN, Shoe, bagPath, limbEnd, squircle} from './primitives';

export type CharacterId =
	| 'tolya'
	| 'lena'
	| 'sema'
	| 'asya'
	| 'kostya'
	| 'vika'
	| 'den'
	| 'zheka'
	| 'lyokha'
	| 'mishanya'
	| 'valera'
	| 'marina'
	| 'artyom'
	| 'kolya'
	| 'semyonych'
	| 'olya'
	| 'timur'
	| 'nastya'
	| 'gosha'
	| 'lera';

export type Pose = 'stand' | 'wave' | 'handsUp' | 'point' | 'phone' | 'shrug' | 'sit';
export type Holding = 'phone' | 'baby' | 'mic' | 'mug';

type Build = {
	headW: number;
	headH: number;
	topW: number;
	botW: number;
	bodyH: number;
	legLen: number;
	armLen: number;
};

const ADULT: Build = {headW: 230, headH: 214, topW: 122, botW: 160, bodyH: 192, legLen: 178, armLen: 152};
const KID: Build = {headW: 204, headH: 190, topW: 98, botW: 128, bodyH: 138, legLen: 108, armLen: 108};

export type CharacterSpec = {
	id: CharacterId;
	name: string;
	role: string;
	build: Build;
	outfit: string;
	shoes: string;
	eyeBags?: boolean;
	stubble?: boolean;
};

export const CAST: Record<CharacterId, CharacterSpec> = {
	tolya: {id: 'tolya', name: 'Толя', role: 'папа, вечно на работе', build: ADULT, outfit: '#8E2C3A', shoes: '#4A3A30'},
	lena: {id: 'lena', name: 'Лена', role: 'мама, организатор всего', build: {...ADULT, botW: 150}, outfit: '#4F8A5B', shoes: '#6B3B2A'},
	sema: {id: 'sema', name: 'Сёма', role: 'сын, 9 лет', build: KID, outfit: '#D9A23A', shoes: '#C23D17'},
	asya: {id: 'asya', name: 'Ася', role: 'дочь, 6 лет', build: {...KID, bodyH: 124, legLen: 96, headW: 196, headH: 184}, outfit: '#EE8FB0', shoes: '#D9567E'},
	kostya: {id: 'kostya', name: 'Костя', role: 'логист, уходит в 6 утра', build: ADULT, outfit: '#2F5DA8', shoes: '#4A3A30'},
	vika: {id: 'vika', name: 'Вика', role: 'иллюстратор', build: {...ADULT, botW: 148}, outfit: '#8FD3BE', shoes: '#F3F1EC'},
	den: {id: 'den', name: 'Дэн', role: 'заводила пацанов', build: ADULT, outfit: '#E07A2F', shoes: '#3A3A3A', stubble: true},
	zheka: {id: 'zheka', name: 'Жека', role: 'шутник, мемолог', build: ADULT, outfit: '#F3F1EC', shoes: '#2C3E8C'},
	lyokha: {
		id: 'lyokha',
		name: 'Лёха «Шкаф»',
		role: 'самый большой и добрый',
		build: {headW: 300, headH: 232, topW: 176, botW: 236, bodyH: 222, legLen: 170, armLen: 160},
		outfit: '#8A8F98',
		shoes: '#F3F1EC',
	},
	mishanya: {id: 'mishanya', name: 'Мишаня', role: 'работает в банке', build: ADULT, outfit: '#F4F4F2', shoes: '#2A2A2A'},
	valera: {id: 'valera', name: 'Валера Потолкин', role: 'мастер натяжных потолков', build: {...ADULT, botW: 170}, outfit: '#EDEDE8', shoes: '#5A4636'},
	marina: {id: 'marina', name: 'Марина Петровна', role: 'учительница, 23 года стажа', build: {...ADULT, botW: 156}, outfit: '#6B4C9A', shoes: '#3B2F45'},
	artyom: {id: 'artyom', name: 'Артём', role: 'выпускник и фрилансер', build: ADULT, outfit: '#7D8A5A', shoes: '#4A3A30', eyeBags: true},
	olya: {id: 'olya', name: 'Оля', role: 'одногруппница, Калининград', build: {...ADULT, botW: 148}, outfit: '#E9A23B', shoes: '#6B3B2A'},
	timur: {id: 'timur', name: 'Тимур', role: 'одногруппник, Казань', build: ADULT, outfit: '#3E7D5A', shoes: '#2A2A2A'},
	nastya: {id: 'nastya', name: 'Настя', role: 'одногруппница, Сочи', build: {...ADULT, botW: 146}, outfit: '#6EC3F2', shoes: '#F3F1EC'},
	gosha: {id: 'gosha', name: 'Гоша', role: 'одногруппник, Владивосток', build: {...ADULT, botW: 168}, outfit: '#C23D17', shoes: '#3A3A3A'},
	lera: {id: 'lera', name: 'Лера', role: 'одногруппница, Новосибирск', build: {...ADULT, botW: 148}, outfit: '#B4475A', shoes: '#2A2A2A'},
	kolya: {id: 'kolya', name: 'Коля', role: 'коллега Кости по складу', build: ADULT, outfit: '#F07A2A', shoes: '#3A3A3A'},
	semyonych: {id: 'semyonych', name: 'Семёныч', role: 'старший на складе', build: {...ADULT, botW: 176, topW: 130}, outfit: '#F07A2A', shoes: '#4A3A30'},
};

type Ctx = {
	hw: number;
	hh: number;
	hy: number;
	top: number;
	bodyTop: number;
	bodyBottom: number;
	topW: number;
	botW: number;
	uid: string;
	/** картинка принта на футболке (у Жеки) */
	print: string;
};

/** Шапка волос/головного убора поверх верхней части головы, с волнистым или ровным низом. */
const cap = (c: Ctx, depth: number, color: string, waves = 0, pad = 6, key = 'a') => {
	const l = -c.hw - pad;
	const r = c.hw + pad;
	const bottom = c.top + c.hh * depth;
	// по бокам волосы спускаются ниже (виски), в центре — чёлка
	const sideY = c.top + c.hh * Math.min(depth + 0.2, 0.62);
	const edge = (x: number) => {
		const base = bottom + (sideY - bottom) * Math.abs(x / r) ** 3;
		return waves > 0 ? base + 14 * Math.abs(Math.sin((Math.PI * waves * (x - l)) / (r - l))) : base;
	};
	const xs = Array.from({length: 61}).map((_, i) => r - ((r - l) * i) / 60);
	const edgePts = xs.map((x) => `${x.toFixed(1)},${edge(x).toFixed(1)}`);
	const clip = `M${l - 30},${c.top - 300} L${r + 30},${c.top - 300} L${r + 30},${edge(r)} L${edgePts.join(' L')} L${l - 30},${edge(l)} Z`;
	// id уникален для положения головы: два одинаковых героя в разных позах в одном кадре не делят маску
	const id = `cap-${c.uid}-${key}-${Math.round(c.hy)}`;
	return (
		<g key={key}>
			<defs>
				<clipPath id={id}>
					<path d={clip} />
				</clipPath>
			</defs>
			<path d={squircle(0, c.hy, c.hw * 2 + pad * 2, c.hh + pad * 2)} fill={color} stroke={INK} strokeWidth={OUTLINE} clipPath={`url(#${id})`} />
			<polyline points={edgePts.join(' ')} fill="none" stroke={INK} strokeWidth={OUTLINE - 2} strokeLinejoin="round" strokeLinecap="round" />
		</g>
	);
};

const Hood: React.FC<{c: Ctx; color: string}> = ({c, color}) => (
	<path
		d={`M${-c.topW * 0.55},${c.bodyTop + 26} Q0,${c.bodyTop + 64} ${c.topW * 0.55},${c.bodyTop + 26} L${c.topW * 0.5},${c.bodyTop - 4} L${-c.topW * 0.5},${c.bodyTop - 4} Z`}
		fill={color}
		stroke={INK}
		strokeWidth={6}
		strokeLinejoin="round"
	/>
);

const Strings: React.FC<{c: Ctx}> = ({c}) => (
	<g stroke={INK} strokeWidth={4} strokeLinecap="round">
		<line x1={-14} y1={c.bodyTop + 40} x2={-18} y2={c.bodyTop + 86} />
		<line x1={14} y1={c.bodyTop + 40} x2={18} y2={c.bodyTop + 86} />
	</g>
);

const Pocket: React.FC<{c: Ctx; color: string}> = ({c, color}) => (
	<path
		d={`M${-c.botW * 0.3},${c.bodyBottom - 18} L${-c.botW * 0.22},${c.bodyBottom - 66} L${c.botW * 0.22},${c.bodyBottom - 66} L${c.botW * 0.3},${c.bodyBottom - 18}`}
		fill={color}
		stroke={INK}
		strokeWidth={5}
		strokeLinejoin="round"
	/>
);

const Zipper: React.FC<{c: Ctx}> = ({c}) => <line x1={0} y1={c.bodyTop + 10} x2={0} y2={c.bodyBottom - 6} stroke={INK} strokeWidth={4} opacity={0.6} />;

/** Детали одежды на туловище (рисуются поверх туловища, под головой). */
const outfitDetails = (id: CharacterId, c: Ctx) => {
	switch (id) {
		case 'tolya':
			return (
				<g>
					<rect x={-c.topW * 0.32} y={c.bodyTop - 4} width={c.topW * 0.64} height={22} rx={10} fill="#6E1F2B" stroke={INK} strokeWidth={5} />
					{/* узор «олени» упрощённо: полоса ромбиков */}
					<rect x={-c.botW * 0.47} y={c.bodyTop + 78} width={c.botW * 0.94} height={30} fill="#B4475A" />
					{Array.from({length: 7}).map((_, i) => (
						<path key={i} d={`M${-c.botW * 0.42 + i * c.botW * 0.14},${c.bodyTop + 93} l9,-10 l9,10 l-9,10 Z`} fill="#F3E3D3" />
					))}
					{[0, 1, 2, 3, 4, 5].map((i) => (
						<line key={i} x1={-c.botW * 0.4 + i * c.botW * 0.16} y1={c.bodyBottom - 18} x2={-c.botW * 0.4 + i * c.botW * 0.16} y2={c.bodyBottom - 4} stroke="#6E1F2B" strokeWidth={4} />
					))}
				</g>
			);
		case 'lena':
			return (
				<g>
					<path d={`M${-26},${c.bodyTop - 2} L0,${c.bodyTop + 60} L26,${c.bodyTop - 2} Z`} fill="#F3EDE2" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
					<line x1={0} y1={c.bodyTop + 60} x2={0} y2={c.bodyBottom - 4} stroke={INK} strokeWidth={4} opacity={0.6} />
					{[0, 1, 2].map((i) => (
						<circle key={i} cx={10} cy={c.bodyTop + 82 + i * 30} r={6} fill="#F3EDE2" stroke={INK} strokeWidth={3} />
					))}
				</g>
			);
		case 'sema':
			return (
				<g>
					<Hood c={c} color="#C48F2C" />
					<Strings c={c} />
					<Pocket c={c} color="#C48F2C" />
				</g>
			);
		case 'asya':
			return (
				<g>
					<rect x={-c.topW * 0.45} y={c.bodyTop} width={c.topW * 0.9} height={40} fill="#FFF6EE" />
					<rect x={-c.topW * 0.32} y={c.bodyTop + 30} width={c.topW * 0.64} height={46} rx={10} fill="#E57A9E" stroke={INK} strokeWidth={5} />
					<line x1={-c.topW * 0.28} y1={c.bodyTop + 34} x2={-c.topW * 0.4} y2={c.bodyTop} stroke={INK} strokeWidth={6} />
					<line x1={c.topW * 0.28} y1={c.bodyTop + 34} x2={c.topW * 0.4} y2={c.bodyTop} stroke={INK} strokeWidth={6} />
					<circle cx={-c.topW * 0.22} cy={c.bodyTop + 40} r={5} fill={INK} />
					<circle cx={c.topW * 0.22} cy={c.bodyTop + 40} r={5} fill={INK} />
				</g>
			);
		case 'kostya':
			return (
				<g>
					<path d={`M${-c.topW * 0.42},${c.bodyTop - 2} L${-6},${c.bodyTop + 40} L${-c.topW * 0.12},${c.bodyTop - 2} Z`} fill="#24497F" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
					<path d={`M${c.topW * 0.42},${c.bodyTop - 2} L${6},${c.bodyTop + 40} L${c.topW * 0.12},${c.bodyTop - 2} Z`} fill="#24497F" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
					<Zipper c={c} />
					<rect x={c.botW * 0.12} y={c.bodyTop + 70} width={38} height={30} rx={5} fill="#24497F" stroke={INK} strokeWidth={4} />
					<rect x={-c.botW * 0.46} y={c.bodyBottom - 26} width={c.botW * 0.92} height={14} fill="#24497F" />
				</g>
			);
		case 'vika':
			return (
				<g>
					<Hood c={c} color="#72BFA8" />
					<Strings c={c} />
					<Pocket c={c} color="#72BFA8" />
				</g>
			);
		case 'den':
			return (
				<g>
					<rect x={-c.topW * 0.36} y={c.bodyTop - 14} width={c.topW * 0.72} height={30} rx={10} fill="#C8641F" stroke={INK} strokeWidth={5} />
					<path d={`M${-c.botW * 0.48},${c.bodyTop + 110} L${-6},${c.bodyTop + 70} L${-6},${c.bodyTop + 100} L${-c.botW * 0.48},${c.bodyTop + 140} Z`} fill="#F2A65A" />
					<path d={`M${c.botW * 0.48},${c.bodyTop + 110} L${6},${c.bodyTop + 70} L${6},${c.bodyTop + 100} L${c.botW * 0.48},${c.bodyTop + 140} Z`} fill="#F2A65A" />
					<Zipper c={c} />
				</g>
			);
		case 'zheka': {
			// принт прямо по ткани: без подложки, смешивается с цветом футболки, чуть «плывёт» по ткани
			const id = `tee-${c.uid}`;
			return (
				<g>
					<defs>
						<filter id={`${id}-fabric`} x="-10%" y="-10%" width="120%" height="120%">
							<feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves={2} seed={3} result="n" />
							<feDisplacementMap in="SourceGraphic" in2="n" scale={1.5} xChannelSelector="R" yChannelSelector="G" />
						</filter>
						<linearGradient id={`${id}-fold`} x1="0" y1="0" x2="1" y2="0.3">
							<stop offset="0" stopColor="#000" stopOpacity={0.1} />
							<stop offset="0.35" stopColor="#000" stopOpacity={0} />
							<stop offset="0.7" stopColor="#000" stopOpacity={0.05} />
							<stop offset="1" stopColor="#000" stopOpacity={0.14} />
						</linearGradient>
					</defs>
					<path d={`M${-30},${c.bodyTop - 2} Q0,${c.bodyTop + 26} 30,${c.bodyTop - 2}`} fill="none" stroke={INK} strokeWidth={5} />
					<g transform={`rotate(-3 0 ${c.bodyTop + 95})`} filter={`url(#${id}-fabric)`} style={{mixBlendMode: 'multiply'}} opacity={0.96}>
						<image href={staticFile(c.print)} x={-52} y={c.bodyTop + 42} width={104} height={104} />
					</g>
					{/* складки ткани поверх принта */}
					<path d={bagPath(c.bodyTop + 2, c.bodyBottom - 2, c.topW - 6, c.botW - 6)} fill={`url(#${id}-fold)`} />
					<path d={`M${-c.botW * 0.3},${c.bodyBottom - 40} q18,-10 34,-2`} stroke="#000" strokeOpacity={0.12} strokeWidth={4} fill="none" strokeLinecap="round" />
					<path d={`M${c.botW * 0.12},${c.bodyBottom - 30} q16,-12 30,-4`} stroke="#000" strokeOpacity={0.1} strokeWidth={4} fill="none" strokeLinecap="round" />
				</g>
			);
		}
		case 'lyokha':
			return (
				<g>
					<rect x={-c.topW * 0.3} y={c.bodyTop - 14} width={c.topW * 0.6} height={30} rx={10} fill="#737882" stroke={INK} strokeWidth={5} />
					<Zipper c={c} />
					{[-1, 1].map((s) => (
						<g key={s} stroke="#fff" strokeWidth={7}>
							<line x1={s * c.botW * 0.36} y1={c.bodyTop + 30} x2={s * c.botW * 0.42} y2={c.bodyBottom - 10} />
							<line x1={s * c.botW * 0.29} y1={c.bodyTop + 30} x2={s * c.botW * 0.34} y2={c.bodyBottom - 10} />
						</g>
					))}
				</g>
			);
		case 'mishanya':
			return (
				<g>
					<path d={`M${-34},${c.bodyTop - 4} L${-4},${c.bodyTop + 26} L${-10},${c.bodyTop + 2} Z`} fill="#fff" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
					<path d={`M${34},${c.bodyTop - 4} L${4},${c.bodyTop + 26} L${10},${c.bodyTop + 2} Z`} fill="#fff" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
					<path d={`M-10,${c.bodyTop + 6} L10,${c.bodyTop + 6} L7,${c.bodyTop + 24} L-7,${c.bodyTop + 24} Z`} fill="#2F4E9A" stroke={INK} strokeWidth={4} />
					<path d={`M-7,${c.bodyTop + 24} L7,${c.bodyTop + 24} L16,${c.bodyTop + 120} L0,${c.bodyTop + 140} L-16,${c.bodyTop + 120} Z`} fill="#2F4E9A" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
					{[0, 1, 2].map((i) => (
						<circle key={i} cx={-c.botW * 0.24} cy={c.bodyTop + 60 + i * 34} r={3.5} fill={INK} opacity={0.5} />
					))}
				</g>
			);
		case 'valera':
			return (
				<g>
					<rect x={-c.topW * 0.46} y={c.bodyTop} width={c.topW * 0.92} height={36} fill="#6F8BA4" />
					<rect x={-c.topW * 0.36} y={c.bodyTop + 28} width={c.topW * 0.72} height={66} rx={8} fill="#E3E3DC" stroke={INK} strokeWidth={5} />
					<line x1={-c.topW * 0.3} y1={c.bodyTop + 32} x2={-c.topW * 0.42} y2={c.bodyTop} stroke={INK} strokeWidth={7} />
					<line x1={c.topW * 0.3} y1={c.bodyTop + 32} x2={c.topW * 0.42} y2={c.bodyTop} stroke={INK} strokeWidth={7} />
					{[
						[-30, 120, 13],
						[40, 150, 9],
						[-50, 170, 7],
						[20, 60, 6],
						[55, 100, 8],
					].map(([x, y, r], i) => (
						<circle key={i} cx={x} cy={c.bodyTop + y} r={r} fill="#B8C7D6" opacity={0.9} />
					))}
					<text x={0} y={c.bodyTop + 68} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={15} fill={INK}>
						НАТЯНЕМ!
					</text>
				</g>
			);
		case 'marina':
			return (
				<g>
					<path d={`M${-24},${c.bodyTop - 2} L0,${c.bodyTop + 54} L24,${c.bodyTop - 2} Z`} fill="#fff" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
					<path d={`M${-c.topW * 0.44},${c.bodyTop} L${-24},${c.bodyTop - 2} L0,${c.bodyTop + 54} L${-c.topW * 0.2},${c.bodyTop + 96} Z`} fill="#5A3E85" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
					<path d={`M${c.topW * 0.44},${c.bodyTop} L${24},${c.bodyTop - 2} L0,${c.bodyTop + 54} L${c.topW * 0.2},${c.bodyTop + 96} Z`} fill="#5A3E85" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
					<circle cx={c.topW * 0.3} cy={c.bodyTop + 120} r={9} fill="#E4572E" stroke={INK} strokeWidth={3} />
				</g>
			);
		case 'kolya':
		case 'semyonych':
			return (
				<g>
					<path d={`M${-26},${c.bodyTop - 2} L0,${c.bodyTop + 50} L26,${c.bodyTop - 2} Z`} fill="#3A3F48" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
					{[70, 130].map((dy) => (
						<rect key={dy} x={-c.botW * 0.47} y={c.bodyTop + dy} width={c.botW * 0.94} height={16} fill="#E3E6EA" stroke={INK} strokeWidth={3} />
					))}
					<line x1={0} y1={c.bodyTop + 50} x2={0} y2={c.bodyBottom - 6} stroke={INK} strokeWidth={4} opacity={0.5} />
				</g>
			);
		case 'artyom':
			return (
				<g>
					<Hood c={c} color="#67734A" />
					<Pocket c={c} color="#67734A" />
					{[-1, 1].map((s) => (
						<path key={s} d={`M${s * c.topW * 0.36},${c.bodyTop - 2} Q${s * c.topW * 0.5},${c.bodyTop + 70} ${s * c.botW * 0.38},${c.bodyTop + 140}`} stroke="#2E4157" strokeWidth={16} fill="none" strokeLinecap="round" />
					))}
				</g>
			);
	}
};

/** Слой за головой и туловищем (рюкзак, задние пряди, козырёк). */
const backLayer = (id: CharacterId, c: Ctx) => {
	switch (id) {
		case 'vika':
			return <rect x={-c.hw - 22} y={c.top - 14} width={c.hw * 2 + 44} height={c.hh * 0.95} rx={44} fill="#2B2230" stroke={INK} strokeWidth={OUTLINE} />;
		case 'sema':
			return <ellipse cx={-c.hw * 0.75} cy={c.top + 4} rx={c.hw * 0.55} ry={20} transform={`rotate(-14 ${-c.hw * 0.75} ${c.top + 4})`} fill="#1F6370" stroke={INK} strokeWidth={6} />;
		case 'olya':
			return (
				<g>
					<path d={`M${-c.hw - 20},${c.top + 30} Q${-c.hw - 40},${c.hy + c.hh * 0.7} ${-c.hw + 10},${c.bodyTop + 80} L${c.hw - 10},${c.bodyTop + 80} Q${c.hw + 40},${c.hy + c.hh * 0.7} ${c.hw + 20},${c.top + 30} Z`} fill="#D9A23A" stroke={INK} strokeWidth={OUTLINE} />
				</g>
			);
		case 'lera':
			return <path d={`M${-c.hw - 16},${c.top + 40} L${-c.hw - 24},${c.bodyTop + 150} L${c.hw + 24},${c.bodyTop + 150} L${c.hw + 16},${c.top + 40} Z`} fill="#2B1B14" stroke={INK} strokeWidth={OUTLINE} />;
		case 'nastya':
			return (
				<g>
					<circle cx={-c.hw - 10} cy={c.hy - 20} r={46} fill="#B8732E" stroke={INK} strokeWidth={OUTLINE} />
					<circle cx={c.hw + 10} cy={c.hy - 20} r={46} fill="#B8732E" stroke={INK} strokeWidth={OUTLINE} />
				</g>
			);
		case 'artyom':
			return (
				<g>
					<rect x={-c.botW * 0.66} y={c.bodyTop - 46} width={c.botW * 1.32} height={c.bodyBottom - c.bodyTop + 30} rx={42} fill="#3F5872" stroke={INK} strokeWidth={OUTLINE} />
					<path d={`M${-30},${c.bodyTop - 46} Q0,${c.bodyTop - 90} 30,${c.bodyTop - 46}`} stroke={INK} strokeWidth={8} fill="none" />
				</g>
			);
		case 'lena':
			return (
				<g>
					<circle cx={0} cy={c.top - 26} r={48} fill="#5B3A29" stroke={INK} strokeWidth={OUTLINE} />
					<path d={`M-24,${c.top - 30} Q0,${c.top - 60} 24,${c.top - 30}`} stroke={INK} strokeWidth={4} fill="none" opacity={0.5} />
				</g>
			);
		case 'marina':
			return (
				<g>
					<path
						d={`M${-c.hw * 0.62},${c.top + 20} C${-c.hw * 0.8},${c.top - 150} ${c.hw * 0.8},${c.top - 150} ${c.hw * 0.62},${c.top + 20} Z`}
						fill="#7A4B3A"
						stroke={INK}
						strokeWidth={OUTLINE}
					/>
					<path d={`M${c.hw * 0.2},${c.top - 70} q-40,-10 -36,30 q4,26 30,20`} stroke={INK} strokeWidth={5} fill="none" opacity={0.6} />
				</g>
			);
		default:
			return null;
	}
};

/** Слой поверх головы: причёски, головные уборы, очки. */
const frontLayer = (id: CharacterId, c: Ctx) => {
	const ex = c.hw * 2 * 0.17;
	const ey = c.hy - c.hw * 2 * 0.02;
	switch (id) {
		case 'tolya':
			return (
				<g>
					<path d={`M${-c.hw * 0.55},${c.top + 26} Q${-c.hw * 0.3},${c.top + 6} ${-c.hw * 0.05},${c.top + 14}`} stroke="#fff" strokeWidth={9} fill="none" strokeLinecap="round" />
					{[-1, 1].map((s) => (
						<path key={s} d={`M${s * (c.hw + 4)},${c.hy - 30} q${s * 14},20 0,46 q${-s * 4},-22 0,-46`} fill="#6B5444" stroke={INK} strokeWidth={5} />
					))}
					{[-1, 1].map((s) => (
						<rect key={s} x={s * ex - 33} y={ey - 27} width={66} height={54} rx={13} fill="#CFE8F5" fillOpacity={0.25} stroke={INK} strokeWidth={8} />
					))}
					<line x1={-ex + 33} y1={ey - 4} x2={ex - 33} y2={ey - 4} stroke={INK} strokeWidth={7} />
				</g>
			);
		case 'lena':
			return (
				<g>
					{cap(c, 0.3, '#5B3A29', 3)}
					<g transform={`rotate(28 22 ${c.top - 26})`}>
						<rect x={-50} y={c.top - 34} width={130} height={16} rx={4} fill="#E9A23B" stroke={INK} strokeWidth={4} />
						<path d={`M80,${c.top - 34} l18,8 l-18,8 Z`} fill="#F3D9B1" stroke={INK} strokeWidth={4} strokeLinejoin="round" />
						<rect x={-60} y={c.top - 34} width={12} height={16} rx={3} fill="#EE8FB0" stroke={INK} strokeWidth={4} />
					</g>
				</g>
			);
		case 'sema':
			return (
				<g>
					{cap(c, 0.27, '#2A7F8F')}
					<path d={`M${-c.hw * 0.2},${c.top + c.hh * 0.27} q14,26 34,0 q10,22 28,0`} fill="#7A4E2E" stroke={INK} strokeWidth={5} />
					<circle cx={0} cy={c.top - 6} r={8} fill="#1F6370" stroke={INK} strokeWidth={4} />
				</g>
			);
		case 'asya':
			return (
				<g>
					{[-1, 1].map((s) => {
						const x0 = s * (c.hw + 2);
						const y0 = c.hy - c.hh * 0.22;
						const pts = Array.from({length: 7}).map((_, i) => `${x0 + s * i * 16},${y0 - i * 12 + (i % 2 ? 16 : -6)}`);
						return (
							<g key={s}>
								<polyline points={pts.join(' ')} fill="none" stroke={INK} strokeWidth={22} strokeLinejoin="round" strokeLinecap="round" />
								<polyline points={pts.join(' ')} fill="none" stroke="#A0663A" strokeWidth={10} strokeLinejoin="round" strokeLinecap="round" />
								<circle cx={x0} cy={y0} r={11} fill="#E57A9E" stroke={INK} strokeWidth={4} />
							</g>
						);
					})}
					{cap(c, 0.3, '#A0663A', 4)}
				</g>
			);
		case 'kostya': {
			const n = 9;
			const circles = Array.from({length: n}).map((_, i) => {
				const t = i / (n - 1);
				const x = -c.hw - 4 + t * (c.hw * 2 + 8);
				const y = c.top + 10 - Math.sin(t * Math.PI) * 26 + (i % 2 ? 8 : -4);
				return {x, y, r: 36};
			});
			const inner = Array.from({length: 4}).map((_, i) => ({x: -c.hw * 0.6 + i * c.hw * 0.4, y: c.top + 22, r: 34}));
			const all = [...circles, ...inner];
			return (
				<g>
					{all.map((p, i) => (
						<circle key={`o${i}`} cx={p.x} cy={p.y} r={p.r} fill={INK} stroke={INK} strokeWidth={OUTLINE * 2} />
					))}
					{all.map((p, i) => (
						<circle key={`f${i}`} cx={p.x} cy={p.y} r={p.r} fill="#3E2A20" />
					))}
					{circles.slice(1, -1).map((p, i) => (
						<path key={`c${i}`} d={`M${p.x - 12},${p.y + 4} q12,-14 24,0`} stroke="#5E4434" strokeWidth={4} fill="none" />
					))}
				</g>
			);
		}
		case 'vika':
			return (
				<g>
					{cap(c, 0.36, '#2B2230', 0, 10)}
					{[-1, 1].map((s) => (
						<rect key={s} x={s > 0 ? c.hw - 18 : -c.hw - 14} y={c.top + 20} width={32} height={c.hh * 0.74} rx={14} fill="#2B2230" stroke={INK} strokeWidth={6} />
					))}
				</g>
			);
		case 'den': {
			const spikes = 7;
			const l = -c.hw - 4;
			const w = c.hw * 2 + 8;
			let d = `M${l},${c.top + 30}`;
			for (let i = 0; i <= spikes; i++) {
				const x = l + (w / spikes) * i;
				const peakX = x - w / spikes / 2;
				if (i > 0) d += ` L${peakX + (i % 2 ? -10 : 8)},${c.top - 36 - (i % 3) * 10} L${x},${c.top + 4}`;
			}
			d += ` L${-l},${c.top + 30} L${-l - 6},${c.top + c.hh * 0.24} Q0,${c.top + c.hh * 0.32} ${l + 6},${c.top + c.hh * 0.24} Z`;
			return <path d={d} fill="#6B4A2E" stroke={INK} strokeWidth={OUTLINE - 1} strokeLinejoin="round" />;
		}
		case 'zheka':
			return (
				<g>
					{cap(c, 0.3, '#2C3E8C', 0, 8)}
					{[
						[-70, 20],
						[-20, 4],
						[40, 14],
						[85, 30],
						[-100, 42],
						[10, 40],
						[60, -6],
					].map(([x, y], i) => (
						<circle key={i} cx={x} cy={c.top + y} r={7} fill="#fff" />
					))}
					<path d={`M${c.hw},${c.top + 40} l46,-30 l6,40 Z`} fill="#2C3E8C" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
					<path d={`M${c.hw},${c.top + 44} l52,10 l-22,34 Z`} fill="#2C3E8C" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
					<circle cx={c.hw + 2} cy={c.top + 44} r={13} fill="#2C3E8C" stroke={INK} strokeWidth={6} />
				</g>
			);
		case 'lyokha':
			return (
				<g>
					{cap(c, 0.2, '#4B4B4B', 0, 4)}
					{Array.from({length: 30}).map((_, i) => (
						<circle key={i} cx={-c.hw * 0.85 + ((i * 37) % (c.hw * 1.7))} cy={c.top + 6 + ((i * 13) % 30)} r={2.5} fill="#7A7A7A" />
					))}
				</g>
			);
		case 'mishanya':
			return (
				<g>
					{cap(c, 0.26, '#4A3426', 0, 6)}
					<path d={`M${-c.hw * 0.35},${c.top - 4} Q${-c.hw * 0.3},${c.top + 30} ${-c.hw * 0.42},${c.top + c.hh * 0.26}`} stroke="#2C1E15" strokeWidth={5} fill="none" />
					<path d={`M${-c.hw * 0.3},${c.top + c.hh * 0.26} Q${c.hw * 0.3},${c.top + c.hh * 0.42} ${c.hw + 6},${c.top + c.hh * 0.24}`} fill="#4A3426" stroke={INK} strokeWidth={6} />
					{[-1, 1].map((s) => (
						<circle key={s} cx={s * ex} cy={ey} r={30} fill="#CFE8F5" fillOpacity={0.2} stroke={INK} strokeWidth={4.5} />
					))}
					<path d={`M${-ex + 30},${ey - 4} Q0,${ey - 14} ${ex - 30},${ey - 4}`} stroke={INK} strokeWidth={4.5} fill="none" />
				</g>
			);
		case 'valera':
			return (
				<g>
					{cap(c, 0.28, '#3F4650', 0, 8)}
					<ellipse cx={0} cy={c.top + c.hh * 0.28} rx={c.hw + 26} ry={20} fill="#2E333B" stroke={INK} strokeWidth={6} />
					<rect x={-26} y={c.top + 6} width={52} height={30} rx={8} fill="#E4572E" stroke={INK} strokeWidth={4} />
					<text x={0} y={c.top + 28} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={18} fill="#fff">
						П
					</text>
				</g>
			);
		case 'marina':
			return (
				<g>
					{cap(c, 0.25, '#7A4B3A', 0, 6)}
					{[-1, 1].map((s) => (
						<path key={s} d={`M${s * ex - 32},${ey + 2} L${s * ex + 32},${ey + 2} Q${s * ex + 30},${ey + 32} ${s * ex},${ey + 32} Q${s * ex - 30},${ey + 32} ${s * ex - 32},${ey + 2} Z`} fill="#CFE8F5" fillOpacity={0.25} stroke={INK} strokeWidth={5} />
					))}
					<line x1={-ex + 32} y1={ey + 6} x2={ex - 32} y2={ey + 6} stroke={INK} strokeWidth={5} />
					{[-1, 1].map((s) => (
						<line key={`t${s}`} x1={s * (ex + 32)} y1={ey + 6} x2={s * (c.hw + 2)} y2={ey + 6} stroke={INK} strokeWidth={5} />
					))}
					{[-1, 1].map((s) => (
						<path key={`ch${s}`} d={`M${s * (c.hw + 2)},${ey + 6} Q${s * (c.hw + 34)},${c.hy + c.hh * 0.5} ${s * 34},${c.bodyTop + 34}`} stroke="#C9A44C" strokeWidth={3.5} strokeDasharray="2 6" strokeLinecap="round" fill="none" />
					))}
				</g>
			);
		case 'kolya':
			return (
				<g>
					{cap(c, 0.3, '#5A6270', 0, 8)}
					<rect x={-c.hw - 8} y={c.top + c.hh * 0.22} width={c.hw * 2 + 16} height={26} rx={12} fill="#4A515E" stroke={INK} strokeWidth={6} />
					<circle cx={0} cy={c.top - 10} r={16} fill="#E4572E" stroke={INK} strokeWidth={5} />
				</g>
			);
		case 'semyonych': {
			const ex = c.hw * 2 * 0.17;
			const my = c.hy + c.hh * 0.06 + c.hw * 2 * 0.15;
			return (
				<g>
					{[-1, 1].map((s) => (
						<path key={s} d={`M${s * (c.hw + 4)},${c.hy - 40} q${s * 16},24 0,60 q${-s * 6},-30 0,-60`} fill="#B8B8B8" stroke={INK} strokeWidth={5} />
					))}
					<path d={`M${-c.hw * 0.4},${c.top + 20} Q0,${c.top + 2} ${c.hw * 0.4},${c.top + 20}`} stroke="#fff" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.8} />
					{/* усы-щётка */}
					<path d={`M${-ex - 12},${my + 6} Q${-ex / 2},${my - 22} 0,${my - 6} Q${ex / 2},${my - 22} ${ex + 12},${my + 6} Q${ex / 2},${my + 4} 0,${my + 8} Q${-ex / 2},${my + 4} ${-ex - 12},${my + 6} Z`} fill="#9A9A9A" stroke={INK} strokeWidth={5} strokeLinejoin="round" />
				</g>
			);
		}
		case 'olya':
			return cap(c, 0.3, '#D9A23A', 3);
		case 'lera':
			return cap(c, 0.36, '#2B1B14', 0, 8);
		case 'nastya':
			return cap(c, 0.28, '#B8732E', 4);
		case 'timur':
			return (
				<g>
					{cap(c, 0.22, '#1D1B18', 0, 4)}
					<path d={`M${-c.hw * 0.5},${c.hy + c.hh * 0.32} Q0,${c.hy + c.hh * 0.5} ${c.hw * 0.5},${c.hy + c.hh * 0.32} L${c.hw * 0.4},${c.hy + c.hh * 0.48} Q0,${c.hy + c.hh * 0.62} ${-c.hw * 0.4},${c.hy + c.hh * 0.48} Z`} fill="#1D1B18" opacity={0.85} />
				</g>
			);
		case 'gosha':
			return (
				<g>
					{cap(c, 0.24, '#C9A44C', 0, 6)}
					<path d={`M${-c.hw * 0.6},${c.top + 4} l20,-60 l30,40 l30,-56 l30,52 l26,-44 l16,64`} fill="#C9A44C" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
				</g>
			);
		case 'artyom':
			return (
				<g>
					{cap(c, 0.26, '#3A2D25', 4)}
					<path d={`M-20,${c.top - 4} q-6,-30 10,-40 M14,${c.top - 2} q10,-26 30,-26 M-50,${c.top + 4} q-20,-16 -14,-34`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />
				</g>
			);
		default:
			return null;
	}
};

const POSES: Record<Pose, {arms: [number, number]; armLen?: number; legs: [number, number]; legLen?: number}> = {
	stand: {arms: [-16, 16], legs: [-7, 7]},
	wave: {arms: [-16, 150], legs: [-7, 7]},
	handsUp: {arms: [-150, 150], legs: [-12, 12]},
	point: {arms: [-16, 92], legs: [-7, 7]},
	phone: {arms: [30, -30], armLen: 0.78, legs: [-6, 6]},
	shrug: {arms: [-70, 70], armLen: 0.8, legs: [-7, 7]},
	sit: {arms: [-24, 24], armLen: 0.85, legs: [-22, 22], legLen: 0.5},
};

export type CharacterProps = {
	id: CharacterId;
	emotion?: Emotion;
	pose?: Pose;
	x?: number;
	y?: number;
	scale?: number;
	flip?: boolean;
	/** что в руках в позе «phone» */
	holding?: Holding;
	blink?: boolean;
	/** доп. поворот всего героя (падения, кувырки), градусы вокруг центра туловища */
	rotate?: number;
	shadow?: boolean;
	/** принт на футболке Жеки: путь в public/. По умолчанию — QR сборки «черти» (серия 1.1) */
	print?: string;
	/** взгляд в сторону: -1…1 */
	look?: number;
};

export const Character: React.FC<CharacterProps> = ({id, emotion = 'neutral', pose = 'stand', x = 0, y = 0, scale = 1, flip = false, holding = 'phone', blink = false, rotate = 0, shadow = true, print = 'blokker/qr-cherti.png', look = 0}) => {
	const spec = CAST[id];
	const b = spec.build;
	const sitting = pose === 'sit';
	// сидя: начало координат — на сиденье, ноги свисают вниз
	const hipY = sitting ? 0 : -b.legLen;
	const bodyBottom = hipY + 10;
	const bodyTop = bodyBottom - b.bodyH;
	const hy = bodyTop - b.headH * 0.36;
	const c: Ctx = {
		hw: b.headW / 2,
		hh: b.headH,
		hy,
		top: hy - b.headH / 2,
		bodyTop,
		bodyBottom,
		topW: b.topW,
		botW: b.botW,
		uid: id,
		print,
	};
	const p = POSES[pose];
	const armLen = b.armLen * (p.armLen ?? 1);
	const shoulderY = bodyTop + 34;
	const shoulders: [number, number][] = [
		[-b.topW * 0.46, shoulderY],
		[b.topW * 0.46, shoulderY],
	];
	const hips: [number, number][] = [
		[-b.botW * 0.18, hipY],
		[b.botW * 0.18, hipY],
	];
	const handEnds = shoulders.map(([sx, sy], i) => limbEnd(sx, sy, armLen, p.arms[i]));
	const legLen = b.legLen * (p.legLen ?? 1);
	const footEnds = hips.map(([hx, hpy], i) => limbEnd(hx, hpy, legLen, p.legs[i]));

	return (
		<g transform={`translate(${x} ${y}) scale(${flip ? -scale : scale} ${scale}) rotate(${rotate} 0 ${(bodyTop + bodyBottom) / 2})`}>
			{/* тень */}
			{shadow && !sitting && rotate === 0 && <ellipse cx={0} cy={4} rx={b.botW * 0.75} ry={16} fill="#000" opacity={0.14} />}
			{backLayer(id, c)}
			{hips.map(([hx, hpy], i) => (
				<Limb key={`l${i}`} x={hx} y={hpy} len={legLen} angle={p.legs[i]} bend={4} width={8} />
			))}
			{footEnds.map((f, i) => (
				<Shoe key={`s${i}`} x={f.x} y={f.y} dir={i === 0 ? -1 : 1} color={spec.shoes} size={b === KID ? 0.85 : 1} />
			))}
			{pose !== 'phone' &&
				shoulders.map(([sx, sy], i) => <Limb key={`a${i}`} x={sx} y={sy} len={armLen} angle={p.arms[i]} bend={i === 0 ? 10 : -10} />)}
			<path d={bagPath(bodyTop, bodyBottom, b.topW, b.botW)} fill={spec.outfit} stroke={INK} strokeWidth={OUTLINE} strokeLinejoin="round" />
			{outfitDetails(id, c)}
			{pose === 'phone' && shoulders.map(([sx, sy], i) => <Limb key={`a${i}`} x={sx} y={sy} len={armLen} angle={p.arms[i]} bend={0} />)}
			{pose !== 'phone' && handEnds.map((h, i) => <Hand key={`h${i}`} x={h.x} y={h.y} />)}
			{id === 'valera' && pose !== 'handsUp' && (
				<g transform={`rotate(-18 ${b.botW * 0.55} ${bodyTop + 80})`}>
					<rect x={b.botW * 0.3} y={bodyTop + 40} width={150} height={56} rx={12} fill="#CFE6F7" stroke={INK} strokeWidth={6} />
					<ellipse cx={b.botW * 0.3 + 150} cy={bodyTop + 68} rx={14} ry={28} fill="#A9CDE8" stroke={INK} strokeWidth={6} />
				</g>
			)}
			<path d={squircle(0, hy, b.headW, b.headH)} fill={SKIN} stroke={INK} strokeWidth={OUTLINE} strokeLinejoin="round" />
			<Face cx={0} cy={hy + b.headH * 0.06} w={b.headW} emotion={emotion} eyeBags={spec.eyeBags} stubble={spec.stubble} blink={blink} look={look} />
			{frontLayer(id, c)}
			{pose === 'phone' && (
				<g>
					{holding === 'phone' && (
						<>
							<rect x={-30} y={bodyTop + 70} width={60} height={96} rx={12} fill="#141311" stroke={INK} strokeWidth={5} />
							<rect x={-24} y={bodyTop + 78} width={48} height={78} rx={7} fill="#E4572E" opacity={0.85} />
						</>
					)}
					{holding === 'baby' && (
						<g>
							<rect x={-62} y={bodyTop + 60} width={124} height={92} rx={44} fill="#BFE3F5" stroke={INK} strokeWidth={6} />
							<path d={squircle(-30, bodyTop + 92, 58, 54)} fill={SKIN} stroke={INK} strokeWidth={5} />
							<path d={`M-44,${bodyTop + 92} q6,-6 10,0 M-26,${bodyTop + 92} q6,-6 10,0`} stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />
							<circle cx={-30} cy={bodyTop + 106} r={4} fill="#E86A6A" />
						</g>
					)}
					{holding === 'mug' && (
						<g>
							<rect x={-30} y={bodyTop + 92} width={60} height={64} rx={10} fill="#E4572E" stroke={INK} strokeWidth={6} />
							<path d={`M30,${bodyTop + 104} q24,4 18,30 q-4,10 -18,8`} stroke={INK} strokeWidth={6} fill="none" />
							<path d={`M-10,${bodyTop + 80} q-8,-14 0,-24 M8,${bodyTop + 82} q-8,-14 0,-24`} stroke="#fff" strokeWidth={4} fill="none" opacity={0.7} strokeLinecap="round" />
						</g>
					)}
					{holding === 'mic' && (
						<g>
							<rect x={-9} y={bodyTop + 66} width={18} height={70} rx={6} fill="#3A3A3A" stroke={INK} strokeWidth={5} />
							<circle cx={0} cy={bodyTop + 58} r={22} fill="#9AA0A8" stroke={INK} strokeWidth={6} />
						</g>
					)}
					{handEnds.map((h, i) => (
						<Hand key={`h${i}`} x={i === 0 ? -30 : 30} y={bodyTop + 130} />
					))}
				</g>
			)}
		</g>
	);
};
