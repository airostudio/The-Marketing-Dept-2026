/**
 * Shared types for the TikTok SiteFlip composition and its render worker.
 *
 * `MakeoverProps` is the single object handed to Remotion as inputProps. The
 * worker builds it from a campaign row (script_json + targets); the studio's
 * sample-props.json is the same shape, so what you preview is what ships.
 */

export type BeatId = 'hook' | 'site1' | 'site2' | 'site3' | 'cta';

export type Beat = {
  id: BeatId;
  /** Seconds on the 60-second timeline. */
  start: number;
  end: number;
  /** The exact words spoken — also what the kinetic captions show. */
  voiceover: string;
  /** The big headline for the beat, plain text. */
  on_screen: string;
  /** Red roast stickers (site beats only). */
  callouts: string[];
  /** Public URL of this beat's voiceover clip, when one was made. */
  audio_url?: string | null;
};

export type Site = {
  businessName: string;
  /** Display domain, e.g. "joesplumbing.com". */
  domain: string;
  /** 0–100, higher is healthier. */
  auditScore: number;
  loadTimeMs: number;
  /** The real audit problems, shown as red stickers. */
  issues: string[];
  /** Playwright recording of the live site on a phone (webm/mp4), or a screenshot. */
  beforeUrl: string | null;
  /** Recording of the Webese.ai redesign. */
  afterUrl: string | null;
};

export type MakeoverProps = {
  city: string;
  niche: string;
  beats: Beat[];
  sites: Site[];
};

export const BEAT_IDS: readonly BeatId[] = ['hook', 'site1', 'site2', 'site3', 'cta'] as const;
