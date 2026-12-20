import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';
import {H, W} from '../shared/backgrounds/Room';
import {Cat} from '../shared/characters/Cat';
import {Character} from '../shared/characters/Character';
import {BlokkerIcon, Breath, Cam, Pop, Sfx, Svg} from '../shared/episodes/kit';
import {
	ACCENT,
	BlokkerMiniFooter,
	CREAM,
	FONT_STACK,
	INK,
	QrMagnetCard,
	ReelAudioTrack,
	ReelSubtitles,
	ReelTiming,
	ReelVignette,
	RetentionBar,
	ScreenDiveOverlay,
	SfxCue,
	TapFinger,
	TopHookPill,
	YELLOW,
} from './ReelKit';
import timingJson from './timing/reel04-timing.json';

const TIMING = timingJson as ReelTiming;
export const REEL04_DURATION = TIMING.durationInFrames;

const segStart = (idx: number, fallback: number) => TIMING.segments[idx]?.from ?? fallback;

const CafeBackground: React.FC = () => (
	<>
		<rect width={W} height={H} fill="#2A201B" />
		<rect x={0} y={0} width={W} height={1180} fill="#3E2E26" />
		{/* Тёплые лампы */}
		{[240, 540, 840].map((lx) => (
			<g key={lx}>
				<line x1={lx} y1={0} x2={lx} y2={240} stroke="#141311" strokeWidth={8} />
				<polygon points={`${lx - 42},240 ${lx + 42},240 ${lx + 72},290 ${lx - 72},290`} fill="#1D1B18" />
				<ellipse cx={lx} cy={292} rx={64} ry={18} fill="#FFE2A8" opacity={0.9} />
				<polygon points={`${lx - 70},290 ${lx + 70},290 ${lx + 240},1180 ${lx - 240},1180`} fill="#FFE2A8" opacity={0.07} />
			</g>
		))}
		{/* Полка и доска с меню */}
		<rect x={140} y={394} width={720} height={154} rx={18} fill="#1E2B24" stroke="#6B4C35" strokeWidth={12} />
		<text x={500} y={456} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill={YELLOW}>
			СТЕЙК РИБАЙ · 4 900 ₽
		</text>
		<text x={500} y={512} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={30} fill="#EFEAE1">
			ЧАЙ ЧЁРНЫЙ · 200 ₽
		</text>
		{/* Камео Валеры Потолкина на дальнем плане (пасхалка по STYLE_BIBLE) */}
		<g opacity={0.55}>
			<Character id="valera" x={920} y={1080} scale={0.44} emotion="neutral" pose="wave" shadow={false} />
		</g>
		{/* Стол */}
		<rect x={0} y={1180} width={W} height={740} fill="#5E402C" stroke={INK} strokeWidth={8} />
		<rect x={0} y={1180} width={W} height={46} fill="#7B553A" />
	</>
);

const LongReceipt: React.FC<{x: number; y: number; h: number}> = ({x, y, h}) => (
	<g>
		<rect x={x} y={y} width={356} height={h} rx={18} fill="#FFFFFF" stroke={INK} strokeWidth={6} style={{filter: 'drop-shadow(0 12px 0 rgba(0,0,0,0.28))'}} />
		<text x={x + 178} y={y + 46} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={26} fill={INK}>
			ЧЕК · 4 ГОСТЯ
		</text>
		<line x1={x + 24} y1={y + 62} x2={x + 332} y2={y + 62} stroke="#CFC8BC" strokeWidth={4} strokeDasharray="8 6" />
		<text x={x + 24} y={y + 102} fontFamily={FONT_STACK} fontWeight={800} fontSize={22} fill={INK}>
			Стейк Рибай
		</text>
		<text x={x + 332} y={y + 102} textAnchor="end" fontFamily={FONT_STACK} fontWeight={900} fontSize={22} fill={INK}>
			4 900 ₽
		</text>
		<text x={x + 24} y={y + 140} fontFamily={FONT_STACK} fontWeight={800} fontSize={22} fill={INK}>
			Коктейли ×3
		</text>
		<text x={x + 332} y={y + 140} textAnchor="end" fontFamily={FONT_STACK} fontWeight={900} fontSize={22} fill={INK}>
			3 600 ₽
		</text>
		<text x={x + 24} y={y + 178} fontFamily={FONT_STACK} fontWeight={800} fontSize={22} fill="#6B665D">
			Чай Дэна
		</text>
		<text x={x + 332} y={y + 178} textAnchor="end" fontFamily={FONT_STACK} fontWeight={800} fontSize={22} fill="#6B665D">
			200 ₽
		</text>
		<line x1={x + 24} y1={y + 206} x2={x + 332} y2={y + 206} stroke={INK} strokeWidth={4} />
		<text x={x + 178} y={y + 252} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={32} fill={ACCENT}>
			ИТОГО: 12 400 ₽
		</text>
	</g>
);

const MockSchetPhone: React.FC<{local: number}> = ({local}) => {
	const swiped = local > 42;
	const cardX = interpolate(local, [34, 52], [228, 340], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const rot = interpolate(local, [34, 52], [0, 8], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	return (
		<g>
			<rect x={156} y={356} width={696} height={910} rx={56} fill="#141311" stroke={INK} strokeWidth={10} />
			<rect x={180} y={380} width={648} height={862} rx={42} fill={CREAM} />
			<BlokkerIcon x={220} y={432} size={46} />
			<text x={282} y={466} fontFamily={FONT_STACK} fontWeight={900} fontSize={30} fill={INK}>
				Кто в компании чайка?
			</text>
			<rect x={220} y={512} width={568} height={14} rx={7} fill="#E5DFD5" />
			<rect x={220} y={512} width={swiped ? 490 : 284} height={14} rx={7} fill={ACCENT} />

			<g transform={`translate(${cardX + 276} 760) rotate(${rot}) translate(${-(cardX + 276)} -760)`}>
				<rect x={cardX} y={576} width={552} height={368} rx={36} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
				<text x={cardX + 276} y={668} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={34} fill={INK}>
					Счёт 12 400 ₽.
				</text>
				<text x={cardX + 276} y={718} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={28} fill="#5C564D">
					Как закрываем чек?
				</text>
				<rect x={cardX + 36} y={784} width={220} height={86} rx={22} fill="#EFEAE1" stroke={INK} strokeWidth={5} />
				<text x={cardX + 146} y={838} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={26} fill={INK}>
					← Поровну
				</text>
				<rect x={cardX + 296} y={784} width={220} height={86} rx={22} fill={ACCENT} stroke={INK} strokeWidth={5} />
				<text x={cardX + 406} y={838} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={24} fill="#FFFFFF">
					За своё →
				</text>
			</g>

			{swiped && (
				<Pop at={48} x={504} y={1088}>
					<rect x={220} y={1020} width={568} height={134} rx={32} fill={YELLOW} stroke={INK} strokeWidth={6} />
					<text x={504} y={1078} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={34} fill={INK}>
						ИНДЕКС ЧАЙКИ: МИШАНЯ 5/5!
					</text>
					<text x={504} y={1122} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={24} fill={INK}>
						счёт поделён честно
					</text>
				</Pop>
			)}
			<TapFinger x={swiped ? 660 : 504} y={826} tapping={local >= 32 && local <= 46} />
		</g>
	);
};

export const Reel04SplitBill: React.FC = () => {
	const f = useCurrentFrame();

	const s1 = segStart(0, 0);
	const s2 = segStart(1, 110);
	const s3 = segStart(2, 220);
	const s4 = segStart(3, 355);
	const s5 = segStart(4, 460);
	const s6 = segStart(5, 580);
	const s7 = segStart(6, 710);

	const showPhone = f >= s5 && f < s6;
	const showQr = f >= s6 && f < s7 + 12;
	const push = showQr ? 1 : interpolate(f, [0, REEL04_DURATION], [1.0, 1.07]);

	const sfxCues: SfxCue[] = [
		{at: s1 + 4, file: 'pop.wav'},
		{at: s2, file: 'tick.wav'},
		{at: s3 + 38, file: 'buzz.wav', volume: 0.45},
		{at: s4, file: 'ding.wav', volume: 0.4},
		{at: s5 - 4, file: 'whoosh.wav', volume: 0.52},
		{at: s5 + 42, file: 'pop.wav', volume: 0.45},
		{at: s6, file: 'pop.wav', volume: 0.45},
	];

	return (
		<AbsoluteFill style={{backgroundColor: '#2A201B'}}>
			<ReelAudioTrack timing={TIMING} beatFile="beat-comedy.wav" sfxCues={sfxCues} punchlineStart={s7} />
			<Svg bg="#2A201B">
				<Cam s={push} cx={504} cy={910}>
					<CafeBackground />

					{f < s5 && (
						<g>
							<TopHookPill
								label={f < s2 ? '«ДАВАЙТЕ ПОРОВНУ!»' : f < s3 ? 'ЧАЙ — 200 ₽ · ЧЕК — 12 400 ₽' : f < s4 ? 'У ДЭНА ДЁРГАЕТСЯ ГЛАЗ' : 'ЖЕКА КИДАЕТ ССЫЛКУ В ЧАТ'}
								sub={f < s2 ? 'он брал стейк и три коктейля' : f < s3 ? 'арифметика по-братски' : f < s4 ? 'Лёха уже прячет салфетки' : 'сборка Блоккера за 15 секунд'}
								y={266}
							/>

							<Breath phase={0}>
								<Character id="den" x={230} y={1360} scale={0.96} emotion={f >= s3 ? 'shock' : 'flat'} pose={f >= s3 ? 'handsUp' : 'sit'} />
							</Breath>
							<Breath phase={1.4}>
								<Character id="mishanya" x={505} y={1350} scale={1.0} emotion="sly" pose="shrug" />
							</Breath>
							<Breath phase={2.2}>
								<Character id="lyokha" x={785} y={1360} scale={0.9} emotion={f >= s3 ? 'awkward' : 'neutral'} pose="sit" flip />
							</Breath>

							{f >= s2 && f < s4 && (
								<Pop at={s2} x={504} y={640}>
									<LongReceipt x={326} y={482} h={284} />
								</Pop>
							)}
							{f >= s4 && (
								<g>
									<Pop at={s4} x={730} y={1200}>
										<Cat x={730} y={1230} scale={0.5} emotion="happy" />
									</Pop>
									<Pop at={s4 + 8} x={504} y={670}>
										<rect x={180} y={560} width={648} height={164} rx={36} fill="#FFFFFF" stroke={INK} strokeWidth={8} />
										<BlokkerIcon x={216} y={608} size={64} />
										<text x={302} y={634} fontFamily={FONT_STACK} fontWeight={900} fontSize={32} fill={ACCENT}>
											Чат компании
										</text>
										<text x={302} y={684} fontFamily={FONT_STACK} fontWeight={800} fontSize={28} fill={INK}>
											Тест: кто тут чайка? →
										</text>
									</Pop>
								</g>
							)}
							<Sfx text="ПО 3 100!" x={788} y={560} at={s3 + 12} dur={34} size={50} rot={8} />
						</g>
					)}

					{showPhone && (
						<g>
							<TopHookPill label="ТЕСТ В БЛОККЕРЕ" sub="свайп + индекс чайки" accentBg={false} y={248} />
							<MockSchetPhone local={f - s5} />
						</g>
					)}

					{f >= s7 + 12 && (
						<g>
							<TopHookPill label="СЧЁТ ЛЮБИТ СБОРКУ" sub="отправь в чат компании!" />
							<Character id="zheka" x={504} y={1360} scale={1.12} emotion="happy" pose="phone" />
							<BlokkerMiniFooter />
						</g>
					)}
				</Cam>

				{showQr && (
					<QrMagnetCard
						at={s6}
						qrFile="reels-gen/qr-schet.png"
						headline="Проверь свой чат друзей"
						subline="Кто в вашей компании чайка с рибаем?"
						shortUrl="blokker.ru/s/schet"
					/>
				)}

				<RetentionBar totalFrames={REEL04_DURATION} y={232} />
				<ScreenDiveOverlay at={s5 - 6} dur={14} />
				<ReelVignette opacity={0.3} />
			</Svg>
			<ReelSubtitles words={TIMING.words} y={1435} />
		</AbsoluteFill>
	);
};

export const Reel04Cover: React.FC = () => (
	<Svg bg="#2A201B">
		<CafeBackground />
		<TopHookPill label="«ДАВАЙТЕ ПОРОВНУ!»" sub="твой чай 200 ₽ · его стейк 4 900 ₽" y={288} />
		<LongReceipt x={362} y={492} h={288} />
		<Character id="den" x={260} y={1390} scale={1.06} emotion="shock" pose="handsUp" />
		<Character id="mishanya" x={555} y={1380} scale={1.1} emotion="sly" pose="shrug" />
		<Character id="lyokha" x={840} y={1390} scale={0.96} emotion="awkward" pose="sit" flip />
		<Cat x={405} y={1285} scale={0.44} emotion="sly" />
		<BlokkerIcon x={492} y={840} size={96} />
	</Svg>
);
