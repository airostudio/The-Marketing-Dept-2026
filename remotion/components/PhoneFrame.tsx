import React from 'react';
import { PHONE, COLORS } from '../theme';

interface PhoneFrameProps {
  children: React.ReactNode;
  /** Border / glow colour: red for the roast, green for the reveal. */
  glow: string;
  style?: React.CSSProperties;
}

/** A phone: the recordings play inside it so they read as "this is what a customer sees". */
export const PhoneFrame: React.FC<PhoneFrameProps> = ({ children, glow, style }) => (
  <div
    style={{
      position: 'absolute',
      left: (1080 - PHONE.width) / 2,
      top: PHONE.top,
      width: PHONE.width,
      height: PHONE.height,
      borderRadius: PHONE.radius,
      padding: PHONE.bezel,
      background: 'linear-gradient(145deg, #1c1c34, #0b0b18)',
      border: `3px solid ${glow}`,
      boxShadow: `0 0 60px ${glow}66, 0 30px 80px rgba(0,0,0,0.6)`,
      ...style,
    }}
  >
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        borderRadius: PHONE.radius - PHONE.bezel,
        overflow: 'hidden',
        background: COLORS.bg,
      }}
    >
      {children}
      <div
        style={{
          position: 'absolute',
          top: 14,
          left: '50%',
          width: 150,
          height: 34,
          marginLeft: -75,
          borderRadius: 20,
          background: '#05050c',
        }}
      />
    </div>
  </div>
);
