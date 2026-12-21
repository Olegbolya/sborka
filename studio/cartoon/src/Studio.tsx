import {Composition, Still} from 'remotion';
import {BgHearts, HEARTS_LOOP} from './shared/stills/BgHearts';
import {Lineup} from './shared/stills/Lineup';
import {REEL01_DURATION, Reel01Cover, Reel01Stroop} from './reels/Reel01Stroop';
import {REEL02_DURATION, Reel02Cover, Reel02FleeTrap, Reel02OfficeBg} from './reels/Reel02FleeTrap';
import {REEL03_DURATION, Reel03Cover, Reel03Detector} from './reels/Reel03Detector';
import {REEL04_DURATION, Reel04Cover, Reel04SplitBill} from './reels/Reel04SplitBill';

export const Studio = () => (
	<>
		<Composition id="BgHearts" component={BgHearts} durationInFrames={HEARTS_LOOP} fps={30} width={1080} height={1920} />
		<Still id="Lineup" component={Lineup} width={2800} height={1900} />

		<Composition id="Reel01Stroop" component={Reel01Stroop} durationInFrames={REEL01_DURATION} fps={30} width={1080} height={1920} />
		<Still id="Reel01Cover" component={Reel01Cover} width={1080} height={1920} />

		<Composition id="Reel02FleeTrap" component={Reel02FleeTrap} durationInFrames={REEL02_DURATION} fps={30} width={1080} height={1920} />
		<Still id="Reel02OfficeBg" component={Reel02OfficeBg} width={1080} height={1920} />
		<Still id="Reel02Cover" component={Reel02Cover} width={1080} height={1920} />

		<Composition id="Reel03Detector" component={Reel03Detector} durationInFrames={REEL03_DURATION} fps={30} width={1080} height={1920} />
		<Still id="Reel03Cover" component={Reel03Cover} width={1080} height={1920} />

		<Composition id="Reel04SplitBill" component={Reel04SplitBill} durationInFrames={REEL04_DURATION} fps={30} width={1080} height={1920} />
		<Still id="Reel04Cover" component={Reel04Cover} width={1080} height={1920} />
	</>
);
