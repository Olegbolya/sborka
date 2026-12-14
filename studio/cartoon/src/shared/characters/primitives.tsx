import React from 'react';

// Палитра бренда Блоккера (docs/STYLE_BIBLE.md)
export const INK = '#1D1B18';
export const CREAM = '#FBFAF7';
export const ACCENT = '#E4572E';
export const YELLOW = '#F2C14E';
export const SKIN = '#FFFDF7';
export const TEAR = '#6EC3F2';
export const BLUSH = '#F4A3A0';

export const OUTLINE = 8;

/** Сквиркл (суперэллипс): фирменная форма головы-«блока». */
export const squircle = (cx: number, cy: number, w: number, h: number, n = 4.2, steps = 96): string => {
	const a = w / 2;
	const b = h / 2;
	const pts: string[] = [];
	for (let i = 0; i < steps; i++) {
		const t = (i / steps) * Math.PI * 2;
		const c = Math.cos(t);
		const s = Math.sin(t);
		const x = cx + a * Math.sign(c) * Math.abs(c) ** (2 / n);
		const y = cy + b * Math.sign(s) * Math.abs(s) ** (2 / n);
		pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
	}
	return `M${pts.join('L')}Z`;
};

/** Мешковатое туловище: скруглённая трапеция, снизу шире. */
export const bagPath = (top: number, bottom: number, topW: number, bottomW: number): string => {
	const r = Math.min(46, (bottom - top) / 3);
	const tl = -topW / 2;
	const tr = topW / 2;
	const bl = -bottomW / 2;
	const br = bottomW / 2;
	return [
		`M${tl + r},${top}`,
		`L${tr - r},${top}`,
		`Q${tr},${top} ${tr + (br - tr) * 0.18},${top + r}`,
		`L${br},${bottom - r}`,
		`Q${br},${bottom} ${br - r},${bottom}`,
		`L${bl + r},${bottom}`,
		`Q${bl},${bottom} ${bl},${bottom - r}`,
		`L${tl - (tl - bl) * 0.18},${top + r}`,
		`Q${tl},${top} ${tl + r},${top}`,
		'Z',
	].join(' ');
};

export type Emotion = 'neutral' | 'happy' | 'sad' | 'shock' | 'determined' | 'sly' | 'talk' | 'cry' | 'flat' | 'awkward';

/** Конечность-палочка с лёгким изгибом: от точки (x1,y1) под углом angle (градусы, 0 — вниз). */
export const limbEnd = (x: number, y: number, len: number, angleDeg: number) => {
	const a = (angleDeg * Math.PI) / 180;
	return {x: x + Math.sin(a) * len, y: y + Math.cos(a) * len};
};

export const Limb: React.FC<{x: number; y: number; len: number; angle: number; bend?: number; width?: number}> = ({
	x,
	y,
	len,
	angle,
	bend = 10,
	width = 7,
}) => {
	const end = limbEnd(x, y, len, angle);
	const mx = (x + end.x) / 2;
	const my = (y + end.y) / 2;
	// изгиб перпендикулярно направлению
	const a = (angle * Math.PI) / 180;
	const cx = mx + Math.cos(a) * bend;
	const cy = my - Math.sin(a) * bend;
	return <path d={`M${x},${y} Q${cx},${cy} ${end.x},${end.y}`} stroke={INK} strokeWidth={width} fill="none" strokeLinecap="round" />;
};

export const Hand: React.FC<{x: number; y: number; r?: number}> = ({x, y, r = 12}) => <circle cx={x} cy={y} r={r} fill={INK} />;

/** Ботинок-«капелька», носком наружу. */
export const Shoe: React.FC<{x: number; y: number; dir: 1 | -1; color: string; size?: number}> = ({x, y, dir, color, size = 1}) => {
	const w = 46 * size;
	const h = 26 * size;
	const d = `M${x - dir * w * 0.35},${y} Q${x - dir * w * 0.45},${y - h} ${x + dir * w * 0.1},${y - h} Q${x + dir * w * 0.75},${y - h * 0.9} ${x + dir * w * 0.7},${y} Z`;
	return <path d={d} fill={color} stroke={INK} strokeWidth={5} strokeLinejoin="round" />;
};

/** Лицо: глаза-овалы с бликом, брови — главный носитель эмоции, рот по ситуации. */
export const Face: React.FC<{cx: number; cy: number; w: number; emotion: Emotion; eyeBags?: boolean; stubble?: boolean; blink?: boolean; look?: number}> = ({
	cx,
	cy,
	w,
	emotion,
	eyeBags,
	stubble,
	blink,
	look = 0,
}) => {
	// взгляд в сторону: всё лицо смещается по горизонтали (-1 — влево, 1 — вправо)
	cx = cx + look * w * 0.09;
	const ex = w * 0.17;
	const ey = cy - w * 0.02;
	const eyeRx = w * 0.05;
	const eyeRy = w * 0.078;
	const browY = ey - w * 0.16;
	const mouthY = cy + w * 0.22;

	const eyes = (() => {
		if (blink) {
			return [-1, 1].map((s) => (
				<line key={s} x1={cx + s * ex - eyeRx * 1.3} y1={ey} x2={cx + s * ex + eyeRx * 1.3} y2={ey} stroke={INK} strokeWidth={6} strokeLinecap="round" />
			));
		}
		if (emotion === 'happy') {
			return [-1, 1].map((s) => (
				<path
					key={s}
					d={`M${cx + s * ex - eyeRx * 1.4},${ey + 4} Q${cx + s * ex},${ey - eyeRy * 1.3} ${cx + s * ex + eyeRx * 1.4},${ey + 4}`}
					stroke={INK}
					strokeWidth={7}
					fill="none"
					strokeLinecap="round"
				/>
			));
		}
		if (emotion === 'awkward') {
			// «очень необычно, зайка»: огромные глаза с белками и маленькими зрачками
			return [-1, 1].map((s) => (
				<g key={s}>
					<ellipse cx={cx + s * ex} cy={ey} rx={eyeRx * 2.3} ry={eyeRy * 1.55} fill="#fff" stroke={INK} strokeWidth={6} />
					<circle cx={cx + s * ex + s * 4} cy={ey + 2} r={eyeRx * 0.85} fill={INK} />
					<circle cx={cx + s * ex + s * 4 + 4} cy={ey - 4} r={eyeRx * 0.3} fill="#fff" />
				</g>
			));
		}
		const scale = emotion === 'shock' ? 1.35 : 1;
		const lid = emotion === 'sly';
		return [-1, 1].map((s) => (
			<g key={s}>
				<ellipse cx={cx + s * ex} cy={ey} rx={eyeRx * scale} ry={eyeRy * scale} fill={INK} />
				<circle cx={cx + s * ex + eyeRx * 0.35} cy={ey - eyeRy * 0.4} r={eyeRx * 0.42 * scale} fill="#fff" />
				{lid && (
					<rect x={cx + s * ex - eyeRx * 1.6} y={ey - eyeRy * 1.4} width={eyeRx * 3.2} height={eyeRy * 0.95} fill={SKIN} />
				)}
				{lid && (
					<line x1={cx + s * ex - eyeRx * 1.4} y1={ey - eyeRy * 0.45} x2={cx + s * ex + eyeRx * 1.4} y2={ey - eyeRy * 0.45} stroke={INK} strokeWidth={5} strokeLinecap="round" />
				)}
			</g>
		));
	})();

	// брови: [внутренний конец dy, внешний конец dy]
	const brow: Record<Emotion, [number, number]> = {
		neutral: [0, 0],
		talk: [-4, 0],
		happy: [-10, -4],
		sad: [-16, 8],
		cry: [-18, 10],
		shock: [-22, -18],
		determined: [14, -8],
		sly: [8, -4],
		flat: [2, 2],
		awkward: [-30, -24],
	};
	const [bin, bout] = brow[emotion];
	const brows = [-1, 1].map((s) => {
		const slyRaise = emotion === 'sly' && s === 1 ? -14 : 0;
		return (
			<line
				key={s}
				x1={cx + s * (ex - w * 0.07)}
				y1={browY + bin + slyRaise}
				x2={cx + s * (ex + w * 0.08)}
				y2={browY + bout + slyRaise}
				stroke={INK}
				strokeWidth={9}
				strokeLinecap="round"
			/>
		);
	});

	const mouthW = w * 0.2;
	const mouth = (() => {
		switch (emotion) {
			case 'happy':
				return (
					<g>
						<path d={`M${cx - mouthW},${mouthY - 8} Q${cx},${mouthY + mouthW * 1.3} ${cx + mouthW},${mouthY - 8} Z`} fill="#7A1E1E" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
						<path d={`M${cx - mouthW * 0.45},${mouthY + mouthW * 0.45} Q${cx},${mouthY + mouthW * 0.2} ${cx + mouthW * 0.45},${mouthY + mouthW * 0.45} Q${cx},${mouthY + mouthW * 0.75} ${cx - mouthW * 0.45},${mouthY + mouthW * 0.45}`} fill="#E86A6A" />
					</g>
				);
			case 'sad':
			case 'cry':
				return <path d={`M${cx - mouthW * 0.6},${mouthY + 10} Q${cx},${mouthY - 16} ${cx + mouthW * 0.6},${mouthY + 10}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />;
			case 'shock':
				return <ellipse cx={cx} cy={mouthY + 6} rx={mouthW * 0.38} ry={mouthW * 0.55} fill="#7A1E1E" stroke={INK} strokeWidth={6} />;
			case 'talk':
				return <ellipse cx={cx} cy={mouthY} rx={mouthW * 0.55} ry={mouthW * 0.38} fill="#7A1E1E" stroke={INK} strokeWidth={6} />;
			case 'awkward':
				return <path d={`M${cx - mouthW * 0.5},${mouthY + 4} Q${cx},${mouthY + 18} ${cx + mouthW * 0.5},${mouthY + 4}`} stroke={INK} strokeWidth={6} fill="none" strokeLinecap="round" />;
			case 'flat':
			case 'determined':
				return <line x1={cx - mouthW * 0.5} y1={mouthY} x2={cx + mouthW * 0.5} y2={mouthY} stroke={INK} strokeWidth={7} strokeLinecap="round" />;
			case 'sly':
				return <path d={`M${cx - mouthW * 0.6},${mouthY} Q${cx},${mouthY + 10} ${cx + mouthW * 0.7},${mouthY - 14}`} stroke={INK} strokeWidth={7} fill="none" strokeLinecap="round" />;
			default:
				return <path d={`M${cx - mouthW * 0.45},${mouthY - 2} Q${cx},${mouthY + 14} ${cx + mouthW * 0.45},${mouthY - 2}`} stroke={INK} strokeWidth={6} fill="none" strokeLinecap="round" />;
		}
	})();

	return (
		<g>
			{stubble &&
				Array.from({length: 26}).map((_, i) => {
					const t = i / 25;
					const x = cx - w * 0.3 + t * w * 0.6;
					const y = mouthY + w * 0.09 + Math.sin(i * 2.3) * 8 - Math.cos(t * Math.PI) * -6;
					return <circle key={i} cx={x} cy={y} r={2} fill={INK} opacity={0.3} />;
				})}
			{(emotion === 'happy' || emotion === 'cry') &&
				[-1, 1].map((s) => (
					<g key={s} opacity={0.75}>
						{[0, 1, 2].map((k) => (
							<line key={k} x1={cx + s * (ex + w * 0.04) + k * 9 - 9} y1={ey + w * 0.12} x2={cx + s * (ex + w * 0.04) + k * 9 - 15} y2={ey + w * 0.17} stroke={BLUSH} strokeWidth={5} strokeLinecap="round" />
						))}
					</g>
				))}
			{eyeBags &&
				[-1, 1].map((s) => (
					<path key={s} d={`M${cx + s * ex - eyeRx * 1.3},${ey + eyeRy * 1.35} Q${cx + s * ex},${ey + eyeRy * 2} ${cx + s * ex + eyeRx * 1.3},${ey + eyeRy * 1.35}`} stroke={INK} strokeWidth={4} fill="none" opacity={0.55} strokeLinecap="round" />
				))}
			{eyes}
			{brows}
			{mouth}
			{(emotion === 'sad' || emotion === 'cry') && (
				<path d={`M${cx + ex + 4},${ey + eyeRy + 6} q-12,22 0,30 q12,-8 0,-30 Z`} fill={TEAR} stroke={INK} strokeWidth={4} />
			)}
			{emotion === 'shock' && (
				<path d={`M${cx + w * 0.42},${cy - w * 0.3} q-10,18 0,24 q10,-6 0,-24 Z`} fill={TEAR} stroke={INK} strokeWidth={4} />
			)}
		</g>
	);
};
