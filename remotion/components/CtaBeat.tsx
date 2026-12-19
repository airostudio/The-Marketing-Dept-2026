import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORS, FONT, SAFE } from '../theme';

/** 0:52–1:00 — "Comment your city + niche for tomorrow's episode". */
export const CtaBeat: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = spring({ frame, fps, config: { damping: 11, stiffness: 180 } });
  const pulse = 1 + Math.sin(frame / 5) * 0.035;
  const bounce = Math.abs(Math.sin(frame / 7)) * 26;

  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', fontFamily: FONT, paddingBottom: SAFE.bottom }}>
      <div style={{ transform: `scale(${(0.5 + 0.5 * s) * pulse})`, opacity: Math.min(1, s * 2), textAlign: 'center' }}>
        <div style={{ fontSize: 70, fontWeight: 800, color: COLORS.textDim, letterSpacing: 4 }}>NEXT EPISODE</div>
        <div
          style={{
            margin: '18px 0 26px',
            fontSize: 130,
            fontWeight: 900,
            lineHeight: 1,
            letterSpacing: -4,
            background: `linear-gradient(135deg, ${COLORS.purple}, ${COLORS.pink}, #f97316)`,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          COMMENT
          <br />
          YOUR CITY
          <br />+ NICHE
        </div>
        <div
          style={{
            display: 'inline-block',
            padding: '18px 44px',
            borderRadius: 60,
            background: COLORS.glass,
            border: `2px solid ${COLORS.glassBorder}`,
            fontSize: 44,
            fontWeight: 800,
            color: COLORS.text,
          }}
        >
          for tomorrow's episode
        </div>
      </div>
      <div
        style={{
          position: 'absolute',
          bottom: SAFE.bottom + 300 - bounce,
          fontSize: 110,
          opacity: interpolate(frame, [20, 40], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
        }}
      >
        👇
      </div>
    </AbsoluteFill>
  );
};
