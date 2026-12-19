import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { COLORS } from '../theme';

/** Slow-drifting neon blobs on near-black: the Audema look, and it never sits still. */
export const Backdrop: React.FC = () => {
  const frame = useCurrentFrame();
  const drift = (speed: number, range: number, phase: number) => Math.sin((frame / 30) * speed + phase) * range;
  const blob = (color: string, x: number, y: number, size: number): React.CSSProperties => ({
    position: 'absolute',
    left: x - size / 2,
    top: y - size / 2,
    width: size,
    height: size,
    borderRadius: '50%',
    background: `radial-gradient(circle, ${color} 0%, rgba(0,0,0,0) 68%)`,
    filter: 'blur(40px)',
    opacity: 0.55,
  });
  const grid = interpolate(frame % 90, [0, 90], [0, 90]);

  return (
    <AbsoluteFill style={{ background: COLORS.bg, overflow: 'hidden' }}>
      <div style={blob(COLORS.purple, 200 + drift(0.5, 120, 0), 420 + drift(0.4, 160, 1), 1000)} />
      <div style={blob(COLORS.pink, 900 + drift(0.45, 140, 2), 1100 + drift(0.35, 180, 0.5), 900)} />
      <div style={blob(COLORS.cyan, 300 + drift(0.3, 100, 4), 1700 + drift(0.5, 120, 3), 800)} />
      <AbsoluteFill
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)',
          backgroundSize: '90px 90px',
          backgroundPosition: `0 ${grid}px`,
          maskImage: 'linear-gradient(to bottom, transparent, black 30%, black 70%, transparent)',
          WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 30%, black 70%, transparent)',
        }}
      />
    </AbsoluteFill>
  );
};
