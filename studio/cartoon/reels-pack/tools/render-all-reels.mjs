import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = join(__dirname, '..', '..');
const MANIFEST = JSON.parse(readFileSync(join(__dirname, '..', 'reels-manifest.json'), 'utf8'));
const OUT_DIR = join(STUDIO_ROOT, 'out', 'reels');
mkdirSync(OUT_DIR, { recursive: true });

const REMOTION_CLI = join(STUDIO_ROOT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
const runRemotion = (args) => execFileSync(process.execPath, [REMOTION_CLI, ...args], {
  cwd: STUDIO_ROOT,
  stdio: 'inherit',
});
const NO_VOICE = process.argv.includes('--no-voice');
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const STILLS_ONLY = process.argv.includes('--stills-only');

// Кэшируем статичный офисный фон с фильтрами (зерно, свет, DOF) один раз — без потери качества.
const needReel02 = ONLY.length === 0 || ONLY.includes('reel02');
const officeBgOut = join(STUDIO_ROOT, 'public', 'reels-gen', 'bg-office.png');
if (needReel02 && !existsSync(officeBgOut)) {
  console.log(`\n=== [cache] фон офиса Reel02OfficeBg -> ${officeBgOut} ===`);
  runRemotion(['still', 'src/index.ts', 'Reel02OfficeBg', officeBgOut, '--log=error']);
}

for (const reel of MANIFEST.reels) {
  if (ONLY.length > 0 && !ONLY.includes(reel.id)) continue;
  const coverOut = join(OUT_DIR, reel.coverFile);
  console.log(`\n=== [${reel.id}] обложка ${reel.coverId} -> ${coverOut} ===`);
  runRemotion(['still', 'src/index.ts', reel.coverId, coverOut, '--log=error']);
  if (STILLS_ONLY) {
    const timing = JSON.parse(readFileSync(join(STUDIO_ROOT, 'src', 'reels', 'timing', `${reel.id}-timing.json`), 'utf8'));
    const actionFrame = Math.min(timing.segments[2]?.from + 20 || 220, timing.durationInFrames - 20);
    const qrFrame = Math.min(timing.segments[reel.qrStartSegment]?.from + 28 || timing.durationInFrames - 120, timing.durationInFrames - 10);
    runRemotion(['still', 'src/index.ts', reel.compositionId, join(OUT_DIR, `${reel.id}-check-action.png`), `--frame=${actionFrame}`, '--log=error']);
    runRemotion(['still', 'src/index.ts', reel.compositionId, join(OUT_DIR, `${reel.id}-check-qr.png`), `--frame=${qrFrame}`, '--log=error']);
    continue;
  }
  const mp4Out = join(OUT_DIR, NO_VOICE ? reel.outputFile.replace('.mp4', '-novoice.mp4') : reel.outputFile);
  console.log(`\n=== [${reel.id}] видео ${reel.compositionId} -> ${mp4Out} ===`);
  runRemotion([
    'render',
    'src/index.ts',
    reel.compositionId,
    mp4Out,
    ...(NO_VOICE ? ['--props={"voice":false}'] : []),
    '--codec=h264',
    '--pixel-format=yuv420p',
    '--crf=20',
    '--audio-codec=aac',
    '--audio-bitrate=192k',
    '--log=error',
  ]);
}
console.log('\nГОТОВО: рендер завершён в out/reels/');
