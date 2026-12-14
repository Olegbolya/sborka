import React from 'react';
import {AbsoluteFill} from 'remotion';
import {CAST, Character, CharacterId} from '../characters/Character';
import {Cat} from '../characters/Cat';
import {CREAM, INK} from '../characters/primitives';

const ROWS: CharacterId[][] = [
	['tolya', 'lena', 'sema', 'asya', 'kostya', 'vika', 'artyom'],
	['den', 'zheka', 'lyokha', 'mishanya', 'valera', 'marina'],
];

export const Lineup: React.FC = () => (
	<AbsoluteFill style={{backgroundColor: CREAM}}>
		<svg viewBox="0 0 2800 1900" width="100%" height="100%">
			<text x={80} y={110} fontFamily="Inter" fontWeight={900} fontSize={72} fill={INK} letterSpacing="-2">
				Герои сериала
			</text>
			{ROWS.map((row, r) =>
				row.map((id, i) => {
					const x = 230 + i * 385 + (r === 1 ? 0 : 0);
					const y = 820 + r * 860;
					return (
						<g key={id}>
							<Character id={id} x={x} y={y} scale={0.62} emotion="neutral" />
							<text x={x} y={y + 70} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={34} fill={INK}>
								{CAST[id].name}
							</text>
							<text x={x} y={y + 108} textAnchor="middle" fontFamily="Inter" fontWeight={500} fontSize={22} fill="#6B665D">
								{CAST[id].role}
							</text>
						</g>
					);
				}),
			)}
			<Cat x={2560} y={1680} scale={0.75} />
			<text x={2560} y={1750} textAnchor="middle" fontFamily="Inter" fontWeight={900} fontSize={34} fill={INK}>
				Кот Пиксель
			</text>
			<text x={2560} y={1788} textAnchor="middle" fontFamily="Inter" fontWeight={500} fontSize={22} fill="#6B665D">
				символ сериала
			</text>
		</svg>
	</AbsoluteFill>
);
