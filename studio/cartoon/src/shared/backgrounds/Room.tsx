import React from 'react';

/** Вертикальный кадр 9:16 и комната с одной точкой схода. */
export const W = 1080;
export const H = 1920;
export const VP = {x: 540, y: 820};
export const BACK = {l: 150, r: 930, t: 330, b: 1200};

export type Pt = [number, number];

/** Точка на луче из точки схода: k = 1 — на задней стене, k > 1 — ближе к зрителю. */
export const ext = ([x, y]: Pt, k: number): Pt => [VP.x + (x - VP.x) * k, VP.y + (y - VP.y) * k];
export const floorY = (k: number) => VP.y + (BACK.b - VP.y) * k;
export const poly = (pts: Pt[]) => pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');

const FAR = 4;

export type RoomColors = {
	backWall: string;
	sideWall: string;
	ceiling: string;
	floorA: string;
	floorB: string;
	floorLine: string;
	floor: 'tiles' | 'planks';
};

/** Коробка комнаты: стены, потолок, пол с плиткой или досками в перспективе. */
export const RoomBox: React.FC<{c: RoomColors}> = ({c}) => {
	const TL: Pt = [BACK.l, BACK.t];
	const TR: Pt = [BACK.r, BACK.t];
	const BL: Pt = [BACK.l, BACK.b];
	const BR: Pt = [BACK.r, BACK.b];
	const ks = [1];
	while (floorY(ks[ks.length - 1]) < H + 200) ks.push(ks[ks.length - 1] * (c.floor === 'tiles' ? 1.16 : 1.1));
	const cols = c.floor === 'tiles' ? 9 : 13;
	const xs = Array.from({length: cols * 3 + 1}).map((_, i) => BACK.l - (BACK.r - BACK.l) + ((BACK.r - BACK.l) * i) / cols);

	return (
		<g>
			<rect x={0} y={0} width={W} height={H} fill={c.ceiling} />
			<polygon points={poly([TL, TR, ext(TR, FAR), ext(TL, FAR)])} fill={c.ceiling} />
			<polygon points={poly([TL, BL, ext(BL, FAR), ext(TL, FAR)])} fill={c.sideWall} />
			<polygon points={poly([TR, BR, ext(BR, FAR), ext(TR, FAR)])} fill={c.sideWall} />
			<rect x={BACK.l} y={BACK.t} width={BACK.r - BACK.l} height={BACK.b - BACK.t} fill={c.backWall} />
			{/* пол */}
			<defs>
				<clipPath id="floorClip">
					<polygon points={poly([BL, BR, ext(BR, FAR), ext(BL, FAR)])} />
				</clipPath>
			</defs>
			<polygon points={poly([BL, BR, ext(BR, FAR), ext(BL, FAR)])} fill={c.floorA} />
			<g clipPath="url(#floorClip)">
			{c.floor === 'tiles' &&
				ks.slice(0, -1).flatMap((k, j) =>
					xs.slice(0, -1).map((x, i) => {
						if ((i + j) % 2) return null;
						const a: Pt = ext([x, BACK.b], k);
						const b: Pt = ext([xs[i + 1], BACK.b], k);
						const d: Pt = ext([x, BACK.b], ks[j + 1]);
						const e: Pt = ext([xs[i + 1], BACK.b], ks[j + 1]);
						return <polygon key={`${i}-${j}`} points={poly([a, b, e, d])} fill={c.floorB} />;
					}),
				)}
			{xs.map((x, i) => {
				const a = ext([x, BACK.b], 1);
				const b = ext([x, BACK.b], FAR);
				return <line key={`v${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c.floorLine} strokeWidth={c.floor === 'tiles' ? 2 : 3} />;
			})}
			{ks.map((k, i) =>
				c.floor === 'tiles' ? (
					<line key={`h${i}`} x1={0} y1={floorY(k)} x2={W} y2={floorY(k)} stroke={c.floorLine} strokeWidth={2} />
				) : (
					// доски: стыки вразбежку
					xs.map((x, j) => {
						if ((i + j) % 3) return null;
						const a = ext([x, BACK.b], k);
						const b = ext([xs[j + 1] ?? x, BACK.b], k);
						return <line key={`h${i}-${j}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c.floorLine} strokeWidth={3} />;
					})
				),
			)}
			</g>
			{/* плинтус */}
			<rect x={BACK.l} y={BACK.b - 22} width={BACK.r - BACK.l} height={22} fill="#000" opacity={0.12} />
			{/* углы комнаты */}
			<g stroke="#000" strokeOpacity={0.12} strokeWidth={3}>
				<line x1={BACK.l} y1={BACK.t} x2={BACK.l} y2={BACK.b} />
				<line x1={BACK.r} y1={BACK.t} x2={BACK.r} y2={BACK.b} />
				<line x1={BACK.l} y1={BACK.b} x2={BACK.r} y2={BACK.b} />
			</g>
		</g>
	);
};

/** Объёмный луч света из окна. */
export const LightBeam: React.FC<{pts: Pt[]; id: string; color?: string; opacity?: number}> = ({pts, id, color = '#FFF4D6', opacity = 0.45}) => (
	<g style={{mixBlendMode: 'screen'}}>
		<defs>
			<linearGradient id={id} x1="0" y1="0" x2="0.6" y2="1">
				<stop offset="0" stopColor={color} stopOpacity={opacity} />
				<stop offset="1" stopColor={color} stopOpacity={0} />
			</linearGradient>
		</defs>
		<polygon points={poly(pts)} fill={`url(#${id})`} />
	</g>
);

/** Тёплое пятно лампы. */
export const Glow: React.FC<{x: number; y: number; r: number; id: string; color?: string; opacity?: number}> = ({x, y, r, id, color = '#FFD38A', opacity = 0.55}) => (
	<g style={{mixBlendMode: 'screen'}}>
		<defs>
			<radialGradient id={id}>
				<stop offset="0" stopColor={color} stopOpacity={opacity} />
				<stop offset="1" stopColor={color} stopOpacity={0} />
			</radialGradient>
		</defs>
		<circle cx={x} cy={y} r={r} fill={`url(#${id})`} />
	</g>
);

/** Виньетка и зерно поверх всего кадра — «живописность». */
export const FilmOverlay: React.FC<{vignette?: number}> = ({vignette = 0.35}) => (
	<g pointerEvents="none">
		<defs>
			<radialGradient id="vig" cx="0.5" cy="0.48" r="0.75">
				<stop offset="0.55" stopColor="#000" stopOpacity={0} />
				<stop offset="1" stopColor="#000" stopOpacity={vignette} />
			</radialGradient>
			<filter id="grain" x="0" y="0" width="100%" height="100%">
				<feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves={2} stitchTiles="stitch" />
				<feColorMatrix type="saturate" values="0" />
			</filter>
		</defs>
		<rect width={W} height={H} fill="url(#vig)" />
		<rect width={W} height={H} filter="url(#grain)" opacity={0.08} style={{mixBlendMode: 'multiply'}} />
	</g>
);

/** Размытие дальнего плана (малая глубина резкости). */
export const DepthBlur: React.FC<{children: React.ReactNode; amount?: number; id: string}> = ({children, amount = 1.6, id}) => (
	<g>
		<defs>
			<filter id={id}>
				<feGaussianBlur stdDeviation={amount} />
			</filter>
		</defs>
		<g filter={`url(#${id})`}>{children}</g>
	</g>
);
