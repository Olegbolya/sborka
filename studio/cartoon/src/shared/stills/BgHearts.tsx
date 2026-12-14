import React from 'react';
import {AbsoluteFill, useCurrentFrame} from 'remotion';

/**
 * Фон для сборки «Пойдёшь со мной?» (серия 1.2): падающие сердечки, бесшовный цикл.
 * Каждое сердечко за длительность ролика проходит ровно целое число экранов — конец совпадает с началом.
 */
export const HEARTS_LOOP = 240; // 8 с при 30 к/с

const PALETTE = ['#E57A9E', '#EE8FB0', '#F4A3A0', '#E4572E', '#FFFFFF'];

export const BgHearts: React.FC<{transparent?: boolean}> = ({transparent}) => {
	const f = useCurrentFrame();
	const W = 1080;
	const H = 1920;
	const hearts = Array.from({length: 46}).map((_, i) => {
		const laps = 1 + (i % 3); // 1–3 экрана за цикл → разные скорости, но цикл бесшовный
		const size = 26 + ((i * 37) % 70);
		const x0 = (i * 211) % W;
		const phase = ((i * 397) % 1000) / 1000;
		const t = (f / HEARTS_LOOP) * laps + phase;
		const y = ((t % 1) * (H + 200)) - 100;
		const sway = Math.sin(((f / HEARTS_LOOP) * Math.PI * 2) * laps + i) * 30;
		const rot = Math.sin(((f / HEARTS_LOOP) * Math.PI * 2) * laps + i * 2) * 20;
		return {x: x0 + sway, y, size, rot, color: PALETTE[i % PALETTE.length], o: 0.45 + ((i * 13) % 50) / 100};
	});
	return (
		<AbsoluteFill style={{background: transparent ? 'transparent' : 'linear-gradient(180deg, #FFD9E3 0%, #FFC2D1 55%, #FFB3C6 100%)'}}>
			<svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%">
				{hearts.map((h, i) => (
					<g key={i} transform={`translate(${h.x} ${h.y}) rotate(${h.rot}) scale(${h.size / 40})`} opacity={h.o}>
						<path d="M0,12 C-4,4 -20,-4 -20,-14 C-20,-24 -8,-28 0,-18 C8,-28 20,-24 20,-14 C20,-4 4,4 0,12 Z" fill={h.color} />
					</g>
				))}
			</svg>
		</AbsoluteFill>
	);
};
