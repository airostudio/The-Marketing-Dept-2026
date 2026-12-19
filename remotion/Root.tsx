import React from 'react';
import { Composition } from 'remotion';
import { TikTokMakeover } from './TikTokMakeover';
import { DURATION_FRAMES, FPS, HEIGHT, WIDTH } from './timeline';
import type { MakeoverProps } from './types';

/** Previewed in `npm run studio`; the worker always passes real props. */
export const DEFAULT_PROPS: MakeoverProps = {
  city: 'Austin',
  niche: 'plumbers',
  beats: [
    { id: 'hook', start: 0, end: 4, voiceover: 'Fixing the worst plumbers websites in Austin.', on_screen: 'WORST PLUMBER SITES IN AUSTIN', callouts: [] },
    { id: 'site1', start: 4, end: 20, voiceover: 'Number one: Lone Star Plumbing. Nine seconds to load on a phone. Not mobile friendly. Watch this. Webese.ai rebuilt it.', on_screen: 'LONE STAR PLUMBING', callouts: ['9.1s to load', 'Not mobile friendly', 'Footer says © 2016'] },
    { id: 'site2', start: 20, end: 36, voiceover: 'Number two: Capital City Rooter. No tap to call and a score of thirty one. Webese.ai rebuilt it.', on_screen: 'CAPITAL CITY ROOTER', callouts: ['No tap-to-call', 'Rigid Wix template'] },
    { id: 'site3', start: 36, end: 52, voiceover: 'Number three: Hill Country Pipe Pros. Four point two seconds to load and zero schema. Webese.ai rebuilt it.', on_screen: 'HILL COUNTRY PIPE PROS', callouts: ['4.2s to load', 'No schema markup'] },
    { id: 'cta', start: 52, end: 60, voiceover: "Comment your city and niche for tomorrow's episode.", on_screen: 'COMMENT YOUR CITY + NICHE', callouts: [] },
  ],
  sites: [
    { businessName: 'Lone Star Plumbing', domain: 'lonestarplumbing.example', auditScore: 22, loadTimeMs: 9100, issues: ['9.1s to load', 'Not mobile friendly'], beforeUrl: null, afterUrl: null },
    { businessName: 'Capital City Rooter', domain: 'capitalcityrooter.example', auditScore: 31, loadTimeMs: 5600, issues: ['No tap-to-call', 'Rigid Wix template'], beforeUrl: null, afterUrl: null },
    { businessName: 'Hill Country Pipe Pros', domain: 'hillcountrypipepros.example', auditScore: 38, loadTimeMs: 4200, issues: ['4.2s to load', 'No schema markup'], beforeUrl: null, afterUrl: null },
  ],
};

export const RemotionRoot: React.FC = () => (
  <Composition
    id="TikTokMakeover"
    component={TikTokMakeover}
    durationInFrames={DURATION_FRAMES}
    fps={FPS}
    width={WIDTH}
    height={HEIGHT}
    defaultProps={DEFAULT_PROPS}
  />
);
