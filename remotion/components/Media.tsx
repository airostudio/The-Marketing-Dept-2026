import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo } from 'remotion';
import { COLORS, FONT } from '../theme';

const VIDEO_RE = /\.(webm|mp4|mov|m4v)(\?|#|$)/i;

export const isVideoUrl = (url: string): boolean => VIDEO_RE.test(url);

interface MediaProps {
  src: string | null;
  /** Shown when there is no recording — the site's name, so the frame is never blank. */
  fallbackLabel: string;
  /** Skip this many frames into a recording. */
  startFrom?: number;
}

/**
 * A site recording (video) or screenshot (image), cover-fitted to its parent.
 * With nothing to show it draws a labelled card instead of an empty frame, so
 * a failed capture is visibly a failed capture in the preview, not a mystery.
 */
export const Media: React.FC<MediaProps> = ({ src, fallbackLabel, startFrom = 0 }) => {
  if (!src) {
    return (
      <AbsoluteFill
        style={{
          background: 'linear-gradient(160deg, #1b1b3a, #0d0d1f)',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: FONT,
          color: COLORS.textDim,
          fontSize: 40,
          fontWeight: 700,
          textAlign: 'center',
          padding: 40,
          whiteSpace: 'pre-line',
        }}
      >
        {fallbackLabel}
      </AbsoluteFill>
    );
  }
  if (isVideoUrl(src)) {
    return (
      <OffthreadVideo
        src={src}
        muted
        startFrom={startFrom}
        style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }}
      />
    );
  }
  return <Img src={src} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }} />;
};
