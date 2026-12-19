import React from 'react';
import { AbsoluteFill, Easing, interpolate, Sequence, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORS, FONT, PHONE, SAFE } from '../theme';
import { loadSeconds } from '../timeline';
import type { Beat, Site } from '../types';
import { Media } from './Media';
import { PhoneFrame } from './PhoneFrame';

/**
 * One 16-second site segment, in frames relative to the beat's start (480 at 30 fps):
 *
 *   0 ─ 36    title card slams in (rank, name, score)
 *   24 ─ 222  BEFORE: the live site on a phone; red roast stickers pop in
 *   222 ─ 270 WIPE: a glowing line sweeps across, the redesign revealed behind it
 *   270 ─ 450 AFTER: the Webese.ai redesign
 *   450 ─ 480 out
 *
 * Expressed as fractions of the beat so a different window length still works.
 */
const T = { titleEnd: 0.075, beforeFrom: 0.05, wipeFrom: 0.4625, wipeTo: 0.5625, afterEnd: 0.9375 };

interface SiteBeatProps {
  beat: Beat;
  site: Site;
  position: 1 | 2 | 3;
  durationInFrames: number;
}

export const SiteBeat: React.FC<SiteBeatProps> = ({ beat, site, position, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const at = (frac: number) => Math.round(frac * durationInFrames);

  const wipeFrom = at(T.wipeFrom);
  const wipeTo = at(T.wipeTo);
  // 0 → 1 as the line crosses; eased so it accelerates then settles.
  const wipe = interpolate(frame, [wipeFrom, wipeTo], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.65, 0, 0.35, 1),
  });
  const revealed = wipe >= 1;
  const phoneInner = PHONE.width - PHONE.bezel * 2;
  const lineX = wipe * phoneInner;

  const enter = spring({ frame, fps, config: { damping: 14, stiffness: 160 } });
  const exit = interpolate(frame, [at(T.afterEnd), durationInFrames], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const glow = wipe < 0.5 ? COLORS.red : COLORS.green;

  // Load time counts up while the BEFORE plays, so the number is felt, not just read.
  const beforeFrames = wipeFrom - at(T.beforeFrom);
  const counted = interpolate(frame, [at(T.beforeFrom), at(T.beforeFrom) + Math.min(beforeFrames, 90)], [0, site.loadTimeMs], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  });

  const stickers = (beat.callouts.length ? beat.callouts : site.issues).slice(0, 3);
  const stickerSlots: Array<{ x: number; y: number; rot: number }> = [
    { x: 40, y: PHONE.top + 190, rot: -8 },
    { x: 400, y: PHONE.top + 470, rot: 6 },
    { x: 50, y: PHONE.top + 740, rot: -5 },
  ];
  const scoreColor = site.auditScore < 40 ? COLORS.red : site.auditScore < 65 ? '#f97316' : COLORS.yellow;

  return (
    <AbsoluteFill style={{ fontFamily: FONT, opacity: exit }}>
      {/* The phone: BEFORE underneath, AFTER revealed over it by the wipe. */}
      <div style={{ opacity: Math.min(1, enter * 1.5), transform: `translateY(${(1 - enter) * 120}px)` }}>
        <PhoneFrame glow={glow}>
          {/* Each recording starts playing at the moment it is first shown, so the
              scroll the viewer sees is the start of the clip, not the end of it. */}
          <Sequence from={at(T.beforeFrom)} layout="none">
            <div style={{ position: 'absolute', inset: 0 }}>
              <Media src={site.beforeUrl} fallbackLabel={`${site.businessName}\n${site.domain}`} />
            </div>
          </Sequence>
          <Sequence from={wipeFrom} layout="none">
            <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 ${(1 - wipe) * 100}% 0 0)` }}>
              <Media src={site.afterUrl} fallbackLabel="Webese.ai redesign preview" />
            </div>
          </Sequence>
          {wipe > 0 && wipe < 1 && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: lineX - 3,
                width: 6,
                background: 'white',
                boxShadow: `0 0 40px 12px ${COLORS.cyan}, 0 0 90px 24px ${COLORS.purple}`,
              }}
            />
          )}
          {/* BEFORE / AFTER tag */}
          <div
            style={{
              position: 'absolute',
              left: 24,
              bottom: 28,
              padding: '10px 26px',
              borderRadius: 40,
              fontSize: 40,
              fontWeight: 900,
              letterSpacing: 4,
              color: 'white',
              background: revealed ? COLORS.green : COLORS.redDeep,
              boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            }}
          >
            {revealed ? 'AFTER' : 'BEFORE'}
          </div>
        </PhoneFrame>
      </div>

      {/* Title card: rank, name, score. */}
      <div
        style={{
          position: 'absolute',
          top: SAFE.top - 10,
          left: SAFE.side,
          right: SAFE.side,
          display: 'flex',
          alignItems: 'center',
          gap: 22,
          opacity: Math.min(1, enter * 2),
          transform: `translateY(${(1 - enter) * -60}px)`,
        }}
      >
        <div
          style={{
            width: 96,
            height: 96,
            flex: 'none',
            borderRadius: 28,
            background: `linear-gradient(135deg, ${COLORS.red}, ${COLORS.redDeep})`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 62,
            fontWeight: 900,
            color: 'white',
            boxShadow: `0 0 40px ${COLORS.red}88`,
          }}
        >
          {position}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 54, fontWeight: 900, color: 'white', lineHeight: 1.05, letterSpacing: -1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {site.businessName}
          </div>
          <div style={{ fontSize: 32, fontWeight: 600, color: COLORS.textDim }}>{site.domain}</div>
        </div>
        {!revealed && (
          <div style={{ textAlign: 'right', flex: 'none' }}>
            <div style={{ fontSize: 74, fontWeight: 900, lineHeight: 1, color: scoreColor }}>{site.auditScore}</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: COLORS.textDim, letterSpacing: 2 }}>/100</div>
          </div>
        )}
      </div>

      {/* Load-time counter, top right of the phone. */}
      {!revealed && frame >= at(T.beforeFrom) && (
        <div
          style={{
            position: 'absolute',
            top: PHONE.top + 120,
            right: 50,
            padding: '10px 22px',
            borderRadius: 18,
            background: 'rgba(0,0,0,0.78)',
            border: `2px solid ${COLORS.red}`,
            color: COLORS.red,
            fontSize: 48,
            fontWeight: 900,
          }}
        >
          ⏱ {loadSeconds(counted)}s
        </div>
      )}

      {/* Red roast stickers, popping in one after another during BEFORE. */}
      {!revealed &&
        stickers.map((text, i) => {
          const slot = stickerSlots[i];
          if (!slot) return null;
          const appear = at(0.12) + i * at(0.075);
          const s = spring({ frame: frame - appear, fps, config: { damping: 9, stiffness: 240, mass: 0.6 } });
          if (frame < appear) return null;
          const out = interpolate(frame, [wipeFrom - 6, wipeFrom + 6], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
          return (
            <div
              key={`${text}-${i}`}
              style={{
                position: 'absolute',
                left: slot.x,
                top: slot.y,
                maxWidth: 480,
                padding: '14px 26px',
                borderRadius: 16,
                background: `linear-gradient(135deg, ${COLORS.red}, ${COLORS.redDeep})`,
                border: '3px solid rgba(255,255,255,0.85)',
                color: 'white',
                fontSize: 42,
                fontWeight: 900,
                letterSpacing: -0.5,
                textTransform: 'uppercase',
                boxShadow: '0 14px 34px rgba(0,0,0,0.55)',
                transform: `rotate(${slot.rot}deg) scale(${0.3 + 0.7 * s})`,
                opacity: Math.min(1, s * 1.8) * out,
              }}
            >
              ✕ {text}
            </div>
          );
        })}

      {/* Reveal badge. */}
      {revealed && (
        <div
          style={{
            position: 'absolute',
            right: 40,
            top: PHONE.top + 100,
            padding: '14px 30px',
            borderRadius: 50,
            background: `linear-gradient(135deg, ${COLORS.purple}, ${COLORS.pink})`,
            color: 'white',
            fontSize: 40,
            fontWeight: 900,
            letterSpacing: 1,
            boxShadow: `0 0 50px ${COLORS.purple}aa`,
            transform: `scale(${spring({ frame: frame - wipeTo, fps, config: { damping: 9, stiffness: 220 } })})`,
          }}
        >
          ✦ WEBESE.AI
        </div>
      )}
    </AbsoluteFill>
  );
};
