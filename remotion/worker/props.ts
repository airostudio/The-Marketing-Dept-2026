/**
 * Campaign row + targets → the props object the composition renders.
 * Pure, so it is covered by the test without any network.
 */

import type { Beat, BeatId, MakeoverProps, Site } from '../types';
import { BEAT_IDS } from '../types';
import type { Campaign, Target } from './db';

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function buildProps(campaign: Campaign, targets: Target[]): MakeoverProps {
  const script = campaign.script_json;
  if (!script || !Array.isArray(script.beats)) throw new Error('The episode has no script.');

  const beats: Beat[] = [];
  for (const id of BEAT_IDS) {
    const b = script.beats.find((x) => x.id === id);
    if (!b || !String(b.voiceover ?? '').trim()) throw new Error(`The script has no "${id}" beat.`);
    beats.push({
      id: id as BeatId,
      start: Number(b.start ?? 0),
      end: Number(b.end ?? 0),
      voiceover: String(b.voiceover),
      on_screen: String(b.on_screen ?? ''),
      callouts: Array.isArray(b.callouts) ? b.callouts.map(String) : [],
      audio_url: b.audio_url ?? null,
    });
  }

  const sorted = [...targets].sort((a, b) => a.rank - b.rank);
  if (sorted.length !== 3) throw new Error(`The episode needs 3 featured sites; it has ${sorted.length}.`);
  const sites: Site[] = sorted.map((t) => ({
    businessName: t.business_name,
    domain: domainOf(t.website_url),
    auditScore: t.audit_score,
    loadTimeMs: t.load_time_ms,
    issues: (t.mobile_issues ?? []).map((i) => String(i.label ?? '')).filter(Boolean),
    beforeUrl: t.before_recording_url,
    afterUrl: t.after_recording_url,
  }));

  return { city: campaign.city, niche: campaign.niche, beats, sites };
}
