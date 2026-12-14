import {Composition, Still} from 'remotion';
import {BgHearts, HEARTS_LOOP} from './shared/stills/BgHearts';
import {Lineup} from './shared/stills/Lineup';

export const Studio = () => (
  <>
    <Composition id="BgHearts" component={BgHearts} durationInFrames={HEARTS_LOOP} fps={30} width={1080} height={1920} />
    <Still id="Lineup" component={Lineup} width={2800} height={1900} />
  </>
);
