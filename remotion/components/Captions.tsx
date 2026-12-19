import React from 'react';
import { spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORS, FONT, SAFE } from '../theme';
import type { TimedWord } from '../timeline';

/** How long a finished caption chunk lingers, in frames. */
const LINGER = 6;

/**
 * Kinetic captions: the spoken words, three at a time, with the word being
 * said lit up and punched in. Drawn at the root so they run continuously
 * across beats; they sit above TikTok's bottom UI.
 */
export const Captions: React.FC<{ words: TimedWord[] }> = ({ words }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // The chunk whose words span the current frame.
  const current = words.find((w) => frame >= w.from && frame < w.to);
  const chunkIndex = current
    ? current.chunk
    : words.filter((w) => w.to <= frame && frame < w.to + LINGER).map((w) => w.chunk).pop();
  if (chunkIndex === undefined) return null;

  const chunk = words.filter((w) => w.chunk === chunkIndex);
  const chunkStart = chunk[0]?.from ?? frame;
  const pop = spring({ frame: frame - chunkStart, fps, config: { damping: 12, stiffness: 220, mass: 0.6 } });

  return (
    <div
      style={{
        position: 'absolute',
        left: SAFE.side,
        right: SAFE.side + 70,
        bottom: SAFE.bottom - 10,
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: '0 22px',
        transform: `scale(${0.88 + 0.12 * pop})`,
        opacity: Math.min(1, pop * 1.4),
        fontFamily: FONT,
        fontWeight: 900,
        fontSize: 84,
        lineHeight: 1.06,
        letterSpacing: -2,
        textTransform: 'uppercase',
        textAlign: 'center',
      }}
    >
      {chunk.map((w, i) => {
        const active = frame >= w.from && frame < w.to;
        return (
          <span
            key={`${w.from}-${i}`}
            style={{
              color: active ? COLORS.yellow : COLORS.text,
              textShadow: '0 6px 0 rgba(0,0,0,0.55), 0 0 28px rgba(0,0,0,0.8)',
              WebkitTextStroke: '3px rgba(0,0,0,0.65)',
              paintOrder: 'stroke fill',
              transform: active ? 'translateY(-6px) scale(1.06)' : 'none',
              display: 'inline-block',
            }}
          >
            {w.text.replace(/^[("“]+|[)"”]+$/g, '')}
          </span>
        );
      })}
    </div>
  );
};
