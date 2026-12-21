import React from 'react';
import {AbsoluteFill, interpolate, staticFile, useCurrentFrame} from 'remotion';
import {Cat} from '../shared/characters/Cat';
import {Character} from '../shared/characters/Character';
import {BlokkerIcon, Breath, Cam, Pop, Sfx, Svg, usePreload} from '../shared/episodes/kit';
import {Atmos, OpenOffice, SetDefs} from '../shared/office/sets';
import {
	ACCENT,
	BlokkerMiniFooter,
	CREAM,
	FONT_STACK,
	H,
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
	W,
} from './ReelKit';
import timingJson from './timing/reel02-timing.json';

const TIMING = timingJson as ReelTiming;
export const REEL02_DURATION = TIMING.durationInFrames;

const segStart = (idx: number, fallback: number) => TIMING.segments[idx]?.from ?? fallback;

const FleeButtonDemo: React.FC<{local: number}> = ({local}) => {
	// Кнопка прыгает 4 раза из-под пальца
	const jumps = [
		{x: 340, y: 740},
		{x: 615, y: 690},
		{x: 325, y: 920},
		{x: 625, y: 910},
		{x: 495, y: 760},
	];
	const stage = local < 30 ? 0 : local < 62 ? 1 : local < 94 ? 2 : local < 126 ? 3 : 4;
	const bx = jumps[stage].x;
	const by = jumps[stage].y;
	const prev = jumps[Math.max(0, stage - 1)];
	const fx = interpolate(local % 30, [0, 22], [prev.x, bx], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	const fy = interpolate(local % 30, [0, 22], [prev.y + 70, by + 20], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

	return (
		<g>
			<rect x={148} y={404} width={712} height={820} rx={52} fill="#141311" stroke={INK} strokeWidth={10} />
			<rect x={172} y={428} width={664} height={772} rx={38} fill={CREAM} />
			<rect x={414} y={444} width={180} height={26} rx={13} fill="#141311" />
			<BlokkerIcon x={212} y={492} size={46} />
			<text x={274} y={525} fontFamily={FONT_STACK} fontWeight={900} fontSize={30} fill={INK}>
				Заявление на пятницу
			</text>
			<text x={504} y={596} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={34} fill={INK}>
				Отпустить в 14:00 с премией?
			</text>

			{/* Убегающая кнопка ДА */}
			<rect x={bx - 134} y={by - 42} width={268} height={84} rx={24} fill={ACCENT} stroke={INK} strokeWidth={6} />
			<text x={bx} y={by + 12} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={32} fill="#FFFFFF">
				ДА, ДОМОЙ!
			</text>

			{/* Кнопка-ловушка */}
			<rect x={228} y={1048} width={552} height={82} rx={24} fill="#E7E1D7" stroke={INK} strokeWidth={5} />
			<text x={504} y={1099} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={28} fill={INK}>
				Я обожаю дежурить в субботу
			</text>

			<TapFinger x={fx} y={fy} tapping={local % 30 >= 22} />
		</g>
	);
};

const BuilderPeek: React.FC<{local: number}> = ({local}) => {
	const toggleOn = local > 34;
	const toggleX = interpolate(local, [30, 42], [656, 718], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
	return (
		<g>
			<rect x={148} y={396} width={712} height={820} rx={52} fill="#141311" stroke={INK} strokeWidth={10} />
			<rect x={172} y={420} width={664} height={772} rx={38} fill={CREAM} />
			<BlokkerIcon x={212} y={462} size={50} />
			<text x={278} y={498} fontFamily={FONT_STACK} fontWeight={900} fontSize={32} fill={INK}>
				Редактор Блоккера
			</text>

			<rect x={212} y={548} width={584} height={116} rx={28} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<text x={244} y={600} fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill={INK}>
				Поведение блока: «Убегает»
			</text>
			<text x={244} y={638} fontFamily={FONT_STACK} fontWeight={700} fontSize={22} fill="#6B665D">
				дистанция 135 · попыток 5
			</text>
			<rect x={636} y={580} width={120} height={54} rx={27} fill={toggleOn ? '#2E9B5F' : '#CFC8BC'} stroke={INK} strokeWidth={4} />
			<circle cx={toggleX} cy={607} r={20} fill="#FFFFFF" stroke={INK} strokeWidth={4} />

			<rect x={212} y={700} width={584} height={190} rx={28} fill="#FFFFFF" stroke={INK} strokeWidth={6} />
			<text x={244} y={752} fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill={ACCENT}>
				КОГДА нажали кнопку «ДА»
			</text>
			<text x={244} y={806} fontFamily={FONT_STACK} fontWeight={900} fontSize={28} fill={INK}>
				СДЕЛАТЬ → экран «Реакция мангуста»
			</text>
			<text x={244} y={856} fontFamily={FONT_STACK} fontWeight={700} fontSize={22} fill="#6B665D">
				готово за 1 минуту · без кода
			</text>

			<rect x={252} y={954} width={504} height={92} rx={28} fill={ACCENT} stroke={INK} strokeWidth={6} />
			<text x={504} y={1012} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={36} fill="#FFFFFF">
				Опубликовать + QR
			</text>
			<TapFinger x={toggleX} y={615} tapping={local >= 30 && local <= 38} />
		</g>
	);
};

export const Reel02OfficeBg: React.FC = () => (
	<Svg bg="#1E2430">
		<SetDefs />
		<OpenOffice />
		<Atmos rays warm={0.08} />
	</Svg>
);

export const Reel02FleeTrap: React.FC = () => {
	const f = useCurrentFrame();
	const bgUrls = React.useMemo(() => [staticFile('reels-gen/bg-office.png')], []);
	usePreload(bgUrls);

	const s1 = segStart(0, 0);
	const s2 = segStart(1, 95);
	const s3 = segStart(2, 180);
	const s4 = segStart(3, 330);
	const s5 = segStart(4, 425);
	const s6 = segStart(5, 535);
	const s7 = segStart(6, 675);

	const showDemo = f >= s2 && f < s4;
	const showBuilder = f >= s5 && f < s6;
	const showQr = f >= s6 && f < s7 + 10;

	const push = showQr ? 1 : interpolate(f, [0, REEL02_DURATION], [1.0, 1.08]);

	const sfxCues: SfxCue[] = [
		{at: s1 + 4, file: 'pop.wav'},
		{at: s2, file: 'whoosh.wav'},
		{at: s2 + 28, file: 'pop.wav'},
		{at: s2 + 60, file: 'pop.wav'},
		{at: s2 + 92, file: 'pop.wav'},
		{at: s3 + 52, file: 'buzz.wav', volume: 0.45},
		{at: s4, file: 'ding.wav', volume: 0.38},
		{at: s5 - 4, file: 'whoosh.wav', volume: 0.52},
		{at: s5 + 34, file: 'click.wav', volume: 0.5},
		{at: s6, file: 'pop.wav', volume: 0.45},
	];

	return (
		<AbsoluteFill style={{backgroundColor: '#1E2430'}}>
			<ReelAudioTrack timing={TIMING} beatFile="beat-comedy.wav" sfxCues={sfxCues} punchlineStart={s7} />
			<Svg bg="#1E2430">
				<Cam s={push} cx={504} cy={900}>
					<image href={staticFile('reels-gen/bg-office.png')} x={0} y={0} width={W} height={H} />

					{/* Сцена 1: Офисный хук */}
					{f < s2 && (
						<g>
							<TopHookPill label="ПЯТНИЦА ДО 14:00?!" sub="приказ шефа с подвохом" y={280} />
							<Breath phase={0}>
								<Character id="kostya" x={340} y={1365} scale={1.1} emotion="shock" pose="handsUp" />
							</Breath>
							<Breath phase={2}>
								<Character id="mishanya" x={700} y={1365} scale={1.08} emotion="happy" pose="point" flip />
							</Breath>
							<Cat x={520} y={1295} scale={0.44} emotion="sly" />
							<Pop at={s1 + 12} x={504} y={540}>
								<rect x={144} y={446} width={720} height={176} rx={36} fill="#FFFFFF" stroke={INK} strokeWidth={8} />
								<text x={504} y={518} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={44} fill={ACCENT}>
									ЖМИ «ДА» И ИДИ ДОМОЙ
								</text>
								<text x={504} y={576} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={800} fontSize={30} fill={INK}>
									(но кнопка немного стеснительная)
								</text>
							</Pop>
						</g>
					)}

					{/* Сцена 2–3: Убегающая кнопка */}
					{showDemo && (
						<g>
							<TopHookPill
								label={f >= s3 + 48 ? 'МИШАНЯ В ЛОВУШКЕ!' : 'ПОПЫТКА НАЖАТЬ «ДА»'}
								sub={f >= s3 + 48 ? 'записан на дежурство в субботу' : 'она реально убегает из-под пальца'}
								y={266}
							/>
							<FleeButtonDemo local={f - s2} />
							<Sfx text="ВЖУХ!" x={780} y={640} at={s2 + 30} dur={22} size={58} />
							<Sfx text="МИМО!" x={260} y={960} at={s2 + 62} dur={22} size={58} rot={8} />
						</g>
					)}

					{/* Сцена 4: Кот Пиксель перед решением */}
					{f >= s4 && f < s5 && (
						<g>
							<TopHookPill label="СЕКРЕТ ПРОСТОЙ" sub="одно поведение «Убегает»" accentBg={false} />
							<Breath phase={1}>
								<Character id="kostya" x={496} y={1360} scale={1.18} emotion="determined" pose="phone" />
							</Breath>
							<Pop at={s4 + 4} x={740} y={1200}>
								<Cat x={740} y={1260} scale={0.56} emotion="happy" />
							</Pop>
							<Sfx text="мяу" x={780} y={1020} at={s4 + 14} dur={28} size={50} rot={6} />
						</g>
					)}

					{/* Сцена 5: Нырок в редактор Блоккера */}
					{showBuilder && (
						<g>
							<TopHookPill label="В БЛОККЕРЕ — 1 МИНУТА" sub="собрал из блоков и сценария" accentBg={false} y={266} />
							<BuilderPeek local={f - s5} />
						</g>
					)}

					{/* Финальный панчлайн-петля */}
					{f >= s7 + 10 && (
						<g>
							<TopHookPill label="ШЕФ СОБРАЛ БЫСТРЕЕ" sub="отправь ловушку коллеге!" />
							<Character id="mishanya" x={350} y={1360} scale={1.08} emotion="cry" pose="shrug" />
							<Character id="kostya" x={690} y={1360} scale={1.08} emotion="sly" pose="phone" flip />
							<BlokkerMiniFooter />
						</g>
					)}
				</Cam>

				{showQr && (
					<QrMagnetCard
						at={s6}
						qrFile="reels-gen/qr-knopka.png"
						headline="Поймай кнопку сам!"
						subline="Или скопируй ссылку и разыграй коллегу"
						shortUrl="blokker.ru/s/knopka"
					/>
				)}

				<RetentionBar totalFrames={REEL02_DURATION} y={232} />
				<ScreenDiveOverlay at={s5 - 6} dur={14} />
				<ReelVignette opacity={0.28} />
			</Svg>
			<ReelSubtitles words={TIMING.words} y={1435} />
		</AbsoluteFill>
	);
};

export const Reel02Cover: React.FC = () => (
	<Svg bg="#1E2430">
		<SetDefs />
		<OpenOffice />
		<Atmos rays warm={0.1} />
		<TopHookPill label="КНОПКА УБЕГАЕТ ОТ ТЕБЯ!" sub="приказ шефа в пятницу в 14:00" y={290} />
		<Character id="kostya" x={340} y={1380} scale={1.15} emotion="shock" pose="handsUp" />
		<Character id="mishanya" x={760} y={1380} scale={1.15} emotion="sly" pose="phone" flip />
		<Cat x={550} y={1295} scale={0.48} emotion="sly" />
		<rect x={230} y={620} width={620} height={156} rx={36} fill={ACCENT} stroke={INK} strokeWidth={10} style={{filter: 'drop-shadow(0 18px 0 rgba(29,27,24,0.35))'}} />
		<text x={540} y={718} textAnchor="middle" fontFamily={FONT_STACK} fontWeight={900} fontSize={68} fill="#FFFFFF">
			ДА, ДОМОЙ!
		</text>
		<BlokkerIcon x={486} y={456} size={96} />
	</Svg>
);
