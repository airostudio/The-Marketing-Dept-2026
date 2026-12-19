/** Audema's dark glassmorphism palette, as the video draws it. */
export const COLORS = {
  bg: '#070711',
  bgElevated: '#12122a',
  text: '#ffffff',
  textDim: 'rgba(255,255,255,0.68)',
  purple: '#a855f7',
  pink: '#ec4899',
  cyan: '#06b6d4',
  green: '#10b981',
  red: '#ef4444',
  redDeep: '#b91c1c',
  yellow: '#facc15',
  glass: 'rgba(255,255,255,0.06)',
  glassBorder: 'rgba(255,255,255,0.14)',
} as const;

/** System stack on purpose: a render machine without network access must not stall on a web font. */
export const FONT = "Inter, 'Helvetica Neue', Arial, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** The phone mock-up both recordings play inside. */
export const PHONE = { width: 600, height: 1100, top: 260, radius: 64, bezel: 14 } as const;

/** TikTok draws its UI over the bottom ~20% and right ~14%; captions stay clear of both. */
export const SAFE = { top: 150, bottom: 380, side: 60 } as const;
