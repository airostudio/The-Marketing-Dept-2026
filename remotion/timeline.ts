/**
 * The 60-second timeline, as pure functions — no React, no Remotion — so the
 * frame math is testable without rendering anything.
 */

import { BEAT_IDS, type Beat, type BeatId, type MakeoverProps } from './types';

export const FPS = 30;
export const WIDTH = 1080;
export const HEIGHT = 1920;
export const DURATION_SECONDS = 60;
export const DURATION_FRAMES = DURATION_SECONDS * FPS;

/** The fixed beat windows. The composition is cut to these exact seconds. */
export const BEAT_WINDOWS: Record<BeatId, { start: number; end: number }> = {
  hook: { start: 0, end: 4 },
  site1: { start: 4, end: 20 },
  site2: { start: 20, end: 36 },
  site3: { start: 36, end: 52 },
  cta: { start: 52, end: 60 },
};

export function secondsToFrames(seconds: number): number {
  return Math.round(seconds * FPS);
}

export interface BeatFrames {
  beat: Beat;
  from: number;
  duration: number;
}

/**
 * Every beat placed on the frame timeline. The windows are fixed, so a script
 * that carries different start/end seconds cannot stretch the video past 60 s
 * or open a gap: the window for the beat's id wins.
 */
export function layoutBeats(beats: Beat[]): BeatFrames[] {
  const out: BeatFrames[] = [];
  for (const id of BEAT_IDS) {
    const beat = beats.find((b) => b.id === id);
    if (!beat) continue;
    const w = BEAT_WINDOWS[id];
    out.push({ beat, from: secondsToFrames(w.start), duration: secondsToFrames(w.end - w.start) });
  }
  return out;
}

export interface TimedWord {
  text: string;
  /** First frame (absolute) the word is the highlighted one. */
  from: number;
  /** Frame (absolute) the next word takes over. */
  to: number;
  /** Which caption chunk this word belongs to. Unique across the whole video: "site1:0", "site1:1", … */
  chunk: string;
}

/**
 * Spread a beat's words across its window, leaving the last 8% quiet so the
 * captions are gone before the next beat starts. Words are weighted by length
 * (a long word takes longer to say), which tracks speech far better than an
 * even split.
 */
export function timeWords(beatFrames: BeatFrames, chunkSize = 3): TimedWord[] {
  const words = beatFrames.beat.voiceover.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const span = Math.floor(beatFrames.duration * 0.92);
  const weights = words.map((w) => 1 + Math.min(w.replace(/[^\p{L}\p{N}]/gu, '').length, 12) / 6 + (/[.!?]$/.test(w) ? 0.6 : /[,;:]$/.test(w) ? 0.3 : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return words.map((text, i) => {
    const w = weights[i] ?? 1;
    const from = beatFrames.from + Math.round((acc / total) * span);
    acc += w;
    const to = beatFrames.from + Math.round((acc / total) * span);
    return { text, from, to: Math.max(to, from + 1), chunk: `${beatFrames.beat.id}:${Math.floor(i / chunkSize)}` };
  });
}

/** Which beat is on screen at an absolute frame. */
export function beatAt(frame: number, laid: BeatFrames[]): BeatFrames | undefined {
  return laid.find((b) => frame >= b.from && frame < b.from + b.duration);
}

export function loadSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

/** Pad or trim a props object to what the composition can draw without throwing. */
export function sanitiseProps(props: MakeoverProps): MakeoverProps {
  return {
    ...props,
    beats: props.beats ?? [],
    sites: (props.sites ?? []).slice(0, 3),
  };
}
