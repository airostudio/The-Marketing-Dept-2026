import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORS, FONT, SAFE } from '../theme';

interface HookBeatProps {
  niche: string;
  city: string;
}

/** 0:00–0:04 — "Fixing the worst [niche] websites in [city]", slammed in word by word. */
export const HookBeat: React.FC<HookBeatProps> = ({ niche, city }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const lines: Array<{ text: string; color: string; size: number; delay: number }> = [
    { text: 'FIXING THE', color: COLORS.text, size: 96, delay: 0 },
    { text: 'WORST', color: COLORS.red, size: 250, delay: 6 },
    { text: `${niche.toUpperCase()} WEBSITES`, color: COLORS.text, size: niche.length > 12 ? 78 : 104, delay: 14 },
    { text: `IN ${city.toUpperCase()}`, color: COLORS.cyan, size: city.length > 12 ? 84 : 120, delay: 22 },
  ];

  // "WORST" shakes for a few frames after it lands.
  const shake = frame > 10 && frame < 26 ? Math.sin(frame * 3.1) * 7 : 0;

  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', fontFamily: FONT, paddingTop: SAFE.top }}>
      <div
        style={{
          position: 'absolute',
          top: SAFE.top + 40,
          padding: '14px 34px',
          borderRadius: 50,
          background: COLORS.glass,
          border: `2px solid ${COLORS.glassBorder}`,
          color: COLORS.textDim,
          fontWeight: 800,
          fontSize: 38,
          letterSpacing: 6,
          opacity: interpolate(frame, [0, 10], [0, 1], { extrapolateRight: 'clamp' }),
        }}
      >
        WEBSITE MAKEOVER SERIES
      </div>
      {lines.map((l) => {
        const s = spring({ frame: frame - l.delay, fps, config: { damping: 10, stiffness: 200, mass: 0.7 } });
        return (
          <div
            key={l.text}
            style={{
              fontSize: l.size,
              fontWeight: 900,
              letterSpacing: -3,
              lineHeight: 1,
              color: l.color,
              margin: '6px 0',
              textAlign: 'center',
              transform: `translateX(${l.text === 'WORST' ? shake : 0}px) scale(${0.4 + 0.6 * s})`,
              opacity: Math.min(1, s * 1.6),
              textShadow: l.color === COLORS.red ? `0 0 70px ${COLORS.red}aa, 0 10px 0 ${COLORS.redDeep}` : '0 10px 0 rgba(0,0,0,0.5)',
            }}
          >
            {l.text}
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
