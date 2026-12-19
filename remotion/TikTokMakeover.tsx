/**
 * TikTokMakeover — the 60-second, 9:16 (1080×1920) "fixing the worst [niche]
 * websites in [city]" episode.
 *
 *   0:00–0:04  hook
 *   0:04–0:20  site #1: roast (red callouts) → wipe → Webese.ai reveal
 *   0:20–0:36  site #2
 *   0:36–0:52  site #3
 *   0:52–1:00  call to action
 *
 * Kinetic captions carry the three site beats from the script's spoken words (the
 * hook and CTA are kinetic headline type already), and each
 * beat's voiceover clip is placed at its own start second so audio and picture
 * cannot drift apart. Everything is driven by `MakeoverProps`; the render
 * worker builds those from a campaign row, and sample-props.json is the same
 * shape for previewing in `npm run studio`.
 */

import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Sequence, interpolate, useCurrentFrame } from 'remotion';
import { Backdrop } from './components/Backdrop';
import { Captions } from './components/Captions';
import { CtaBeat } from './components/CtaBeat';
import { HookBeat } from './components/HookBeat';
import { SiteBeat } from './components/SiteBeat';
import { COLORS, FONT, SAFE } from './theme';
import { DURATION_FRAMES, layoutBeats, sanitiseProps, timeWords } from './timeline';
import type { BeatId, MakeoverProps } from './types';

const SITE_POSITION: Partial<Record<BeatId, 1 | 2 | 3>> = { site1: 1, site2: 2, site3: 3 };

/** A thin progress bar and the series tag — the only persistent chrome. */
const Hud: React.FC = () => {
  const frame = useCurrentFrame();
  const progress = interpolate(frame, [0, DURATION_FRAMES], [0, 100], { extrapolateRight: 'clamp' });
  return (
    <>
      <div style={{ position: 'absolute', top: 70, left: SAFE.side, right: SAFE.side, height: 8, borderRadius: 4, background: 'rgba(255,255,255,0.16)' }}>
        <div style={{ width: `${progress}%`, height: '100%', borderRadius: 4, background: `linear-gradient(90deg, ${COLORS.purple}, ${COLORS.pink})` }} />
      </div>
      <div
        style={{
          position: 'absolute',
          left: SAFE.side,
          bottom: 120,
          fontFamily: FONT,
          fontWeight: 800,
          fontSize: 30,
          letterSpacing: 4,
          color: COLORS.textDim,
        }}
      >
        WEBESE.AI · SITEFLIP
      </div>
    </>
  );
};

export const TikTokMakeover: React.FC<MakeoverProps> = (rawProps) => {
  const props = useMemo(() => sanitiseProps(rawProps), [rawProps]);
  const laid = useMemo(() => layoutBeats(props.beats), [props.beats]);
  // The hook and the call to action are already big kinetic type of the very
  // words being said; captions over them would only repeat and collide. The
  // three site beats, which are mostly picture, are the ones that need them.
  const words = useMemo(() => laid.filter((b) => b.beat.id in SITE_POSITION).flatMap((b) => timeWords(b)), [laid]);

  return (
    <AbsoluteFill style={{ background: COLORS.bg }}>
      <Backdrop />

      {laid.map(({ beat, from, duration }) => {
        const position = SITE_POSITION[beat.id];
        const site = position ? props.sites[position - 1] : undefined;
        return (
          <Sequence key={beat.id} from={from} durationInFrames={duration} name={beat.id}>
            {beat.id === 'hook' && <HookBeat niche={props.niche} city={props.city} />}
            {beat.id === 'cta' && <CtaBeat />}
            {position && site && <SiteBeat beat={beat} site={site} position={position} durationInFrames={duration} />}
            {beat.audio_url ? <Audio src={beat.audio_url} /> : null}
          </Sequence>
        );
      })}

      <Captions words={words} />
      <Hud />
    </AbsoluteFill>
  );
};
