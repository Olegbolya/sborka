import React from 'react';
import {Emotion, INK, OUTLINE, YELLOW, squircle} from './primitives';

const FUR = '#E8743B';
const FUR_DARK = '#C4562A';

export type CatPose = 'sit' | 'lie';

/**
 * Кот Пиксель — символ сериала. Собран из трёх фигур иконки Блоккера:
 * квадрат (голова-блок), круг (жёлтый жетон), полоса (хвост).
 * Начало координат — точка касания пола под центром кота.
 */
export const Cat: React.FC<{x?: number; y?: number; scale?: number; flip?: boolean; emotion?: Emotion; pose?: CatPose; hat?: 'santa'}> = ({
	x = 0,
	y = 0,
	scale = 1,
	flip = false,
	emotion = 'neutral',
	pose = 'sit',
	hat,
}) => {
	const lie = pose === 'lie';
	const hw = 150;
	const hh = 128;
	const hx = lie ? -70 : 0;
	const hy = lie ? -110 : -250;
	const eyeY = hy + 6;
	const happy = emotion === 'happy';
	const sly = emotion === 'sly' || emotion === 'determined';

	return (
		<g transform={`translate(${x} ${y}) scale(${flip ? -scale : scale} ${scale})`}>
			<ellipse cx={0} cy={4} rx={lie ? 170 : 105} ry={14} fill="#000" opacity={0.14} />
			{/* хвост — «полоса» */}
			{lie ? (
				<>
					<path d="M150,-40 Q240,-30 230,-110" stroke={INK} strokeWidth={46} fill="none" strokeLinecap="round" />
					<path d="M150,-40 Q240,-30 230,-110" stroke={FUR} strokeWidth={30} fill="none" strokeLinecap="round" />
				</>
			) : (
				<>
					<path d="M70,-30 Q190,-20 170,-150" stroke={INK} strokeWidth={46} fill="none" strokeLinecap="round" />
					<path d="M70,-30 Q190,-20 170,-150" stroke={FUR} strokeWidth={30} fill="none" strokeLinecap="round" />
					<path d="M176,-118 L168,-150" stroke={FUR_DARK} strokeWidth={30} strokeLinecap="round" />
				</>
			)}
			{/* туловище */}
			{lie ? (
				<rect x={-140} y={-110} width={300} height={110} rx={52} fill={FUR} stroke={INK} strokeWidth={OUTLINE} />
			) : (
				<path d="M-88,0 Q-100,-150 -40,-190 L40,-190 Q100,-150 88,0 Z" fill={FUR} stroke={INK} strokeWidth={OUTLINE} strokeLinejoin="round" />
			)}
			{/* полоски на спине */}
			{!lie &&
				[-60, -100].map((yy) => (
					<path key={yy} d={`M-70,${yy} q14,-6 22,4`} stroke={FUR_DARK} strokeWidth={8} fill="none" strokeLinecap="round" />
				))}
			{/* лапки */}
			{(lie ? [-110, -40] : [-34, 34]).map((px) => (
				<ellipse key={px} cx={px} cy={-10} rx={26} ry={16} fill={FUR} stroke={INK} strokeWidth={6} />
			))}
			{/* уши */}
			{[-1, 1].map((s) => (
				<path
					key={s}
					d={`M${hx + s * hw * 0.48},${hy - hh * 0.3} L${hx + s * hw * 0.42},${hy - hh * 0.82} L${hx + s * hw * 0.08},${hy - hh * 0.46} Z`}
					fill={FUR}
					stroke={INK}
					strokeWidth={OUTLINE}
					strokeLinejoin="round"
				/>
			))}
			{[-1, 1].map((s) => (
				<path key={`in${s}`} d={`M${hx + s * hw * 0.4},${hy - hh * 0.4} L${hx + s * hw * 0.38},${hy - hh * 0.66} L${hx + s * hw * 0.2},${hy - hh * 0.46} Z`} fill="#F4A3A0" />
			))}
			{/* голова-блок */}
			<path d={squircle(hx, hy, hw, hh, 4.6)} fill={FUR} stroke={INK} strokeWidth={OUTLINE} strokeLinejoin="round" />
			{[-20, 0, 20].map((dx) => (
				<line key={dx} x1={hx + dx} y1={hy - hh * 0.48} x2={hx + dx * 0.8} y2={hy - hh * 0.3} stroke={FUR_DARK} strokeWidth={7} strokeLinecap="round" />
			))}
			{/* мордочка */}
			<ellipse cx={hx} cy={hy + 30} rx={44} ry={26} fill="#FFF3E6" />
			{[-1, 1].map((s) =>
				happy ? (
					<path key={s} d={`M${hx + s * 32 - 12},${eyeY + 2} Q${hx + s * 32},${eyeY - 16} ${hx + s * 32 + 12},${eyeY + 2}`} stroke={INK} strokeWidth={6} fill="none" strokeLinecap="round" />
				) : (
					<g key={s}>
						<ellipse cx={hx + s * 32} cy={eyeY} rx={9} ry={sly ? 6 : 14} fill={INK} />
						{!sly && <circle cx={hx + s * 32 + 3} cy={eyeY - 5} r={4} fill="#fff" />}
					</g>
				),
			)}
			<path d={`M${hx - 8},${hy + 20} L${hx + 8},${hy + 20} L${hx},${hy + 29} Z`} fill="#D9567E" stroke={INK} strokeWidth={3} strokeLinejoin="round" />
			<path d={`M${hx},${hy + 29} q-10,12 -20,4 M${hx},${hy + 29} q10,12 20,4`} stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />
			{[-1, 1].map((s) => (
				<g key={`w${s}`} stroke={INK} strokeWidth={3} strokeLinecap="round" opacity={0.7}>
					<line x1={hx + s * 46} y1={hy + 26} x2={hx + s * 92} y2={hy + 18} />
					<line x1={hx + s * 46} y1={hy + 34} x2={hx + s * 92} y2={hy + 38} />
				</g>
			))}
			{/* ошейник и жёлтый жетон — «круг» */}
			{!lie && (
				<>
					<path d={`M${-52},${hy + hh / 2 + 8} Q0,${hy + hh / 2 + 24} 52,${hy + hh / 2 + 8}`} stroke={INK} strokeWidth={14} fill="none" strokeLinecap="round" />
					<circle cx={0} cy={hy + hh / 2 + 36} r={17} fill={YELLOW} stroke={INK} strokeWidth={5} />
				</>
			)}
			{lie && <circle cx={hx + 40} cy={hy + hh / 2 + 10} r={15} fill={YELLOW} stroke={INK} strokeWidth={5} />}
			{hat === 'santa' && (
				<g>
					<path d={`M${hx - 70},${hy - hh * 0.42} Q${hx - 10},${hy - hh * 1.5} ${hx + 90},${hy - hh * 0.9} L${hx + 70},${hy - hh * 0.42} Z`} fill="#C23D17" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
					<rect x={hx - 80} y={hy - hh * 0.52} width={160} height={26} rx={13} fill="#fff" stroke={INK} strokeWidth={5} />
					<circle cx={hx + 92} cy={hy - hh * 0.9} r={16} fill="#fff" stroke={INK} strokeWidth={5} />
				</g>
			)}
		</g>
	);
};
