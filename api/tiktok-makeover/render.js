/**
 * api/tiktok-makeover/render.js — TikTok SiteFlip: voice the script and queue
 * the 9:16 (1080×1920), 60-second video.
 *
 * POST /api/tiktok-makeover/render   { campaign_id, voiceover? }
 *
 * → { ok, campaign, render: { state, mode, voiceover }, voiceover: {generated, reused},
 *     notes[], missing_env[] }
 *
 * What happens here, and what deliberately does not:
 *
 *   1. Each beat is voiced with ElevenLabs (ELEVENLABS_API_KEY) and the clip is
 *      stored in R2. Beats whose words and voice have not changed keep their
 *      clip, so re-queuing costs no characters. Without the key the video is
 *      rendered with kinetic captions only. `voiceover: false` skips it on purpose.
 *   2. The episode is queued: status → 'rendering', script_json.render.state →
 *      'queued'. If RENDER_WEBHOOK_URL is set it is told straight away.
 *
 * The video itself is NOT rendered inside this function. Remotion needs
 * headless Chromium and ffmpeg, and Playwright has to record each live site,
 * which a serverless function cannot do within its time and size limits. The
 * render worker in /remotion (npm run worker, or Remotion Lambda) claims the
 * job, records the before/after captures, renders the MP4, stores it in R2 and
 * flips the episode to 'ready_to_post'. See docs/tiktok-siteflip-setup.md.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { uploadToR2 } = require('../_lib/r2.js');
const { validateTarget } = require('../_lib/safe-fetch.js');
const { synthesize, audioHash, voiceSettings } = require('../_lib/tiktok-makeover/voice.js');
const {
  BEATS, EPISODE_SIZE, guard, r2Missing, isPublicStorageReady, normaliseUrl, mapLimit, listWords,
  dbFailed, loadOwnedCampaign, loadTargets, patchCampaign,
} = require('../_lib/tiktok-makeover/shared.js');

const RENDERABLE = ['ready_to_render', 'rendering', 'ready_to_post', 'failed'];

/** Tell a push-style render worker there is a job. A failure here is a note, not an error: the job is queued either way. */
async function notifyWorker(campaignId) {
  const url = process.env.RENDER_WEBHOOK_URL;
  if (!url) return { sent: false };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.RENDER_WEBHOOK_SECRET) headers.Authorization = `Bearer ${process.env.RENDER_WEBHOOK_SECRET}`;
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ campaign_id: campaignId, source: 'audema-tiktok-siteflip' }),
      signal: AbortSignal.timeout(8000),
    });
    return r.ok ? { sent: true } : { sent: false, error: `the render worker answered HTTP ${r.status}` };
  } catch (e) {
    return { sent: false, error: `the render worker could not be reached (${e.message})` };
  }
}

module.exports = withFailureReporting('api/tiktok-makeover/render', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-render', max: 4 });
  if (!auth) return;

  const body = req.body || {};
  const campaign = await loadOwnedCampaign(res, auth, body.campaign_id);
  if (!campaign) return;
  if (!RENDERABLE.includes(campaign.status)) {
    const why = campaign.status === 'published' ? 'It has already been published.' : 'Write the script first.';
    return res.status(409).json({ error: `This episode cannot be rendered now. ${why}`, code: 'campaign_not_renderable' });
  }

  const script = campaign.script_json;
  const hasBeats = script && Array.isArray(script.beats) && BEATS.every(b => script.beats.some(x => x && x.id === b.id && String(x.voiceover || '').trim()));
  if (!hasBeats) return res.status(422).json({ error: 'The script is missing beats. Generate the script again.', code: 'script_incomplete' });

  const t = await loadTargets(campaign.id);
  if (!t.ok) return dbFailed(res, t, 'load the featured sites');
  const targets = t.data || [];
  if (targets.length !== EPISODE_SIZE) {
    return res.status(422).json({ error: `The episode needs ${EPISODE_SIZE} sites; it has ${targets.length}.`, code: 'targets_incomplete' });
  }

  // The reveal needs the redesign to show. Name every site still missing one.
  const noPreview = targets.filter(x => !normaliseUrl(x.webese_preview_url));
  if (noPreview.length) {
    return res.status(422).json({
      error: `Add the Webese.ai preview link for ${listWords(noPreview.map(x => x.business_name))} — the video needs the redesign to reveal.`,
      code: 'webese_preview_missing',
      targets: noPreview.map(x => x.id),
    });
  }

  // The worker's browser will open these, so they get the same SSRF gate as the
  // live sites (the worker re-checks every request, this stops it at the door).
  for (const x of targets) {
    const v = await validateTarget(normaliseUrl(x.webese_preview_url));
    if (!v.ok) {
      return res.status(422).json({
        error: `The Webese.ai preview link for ${x.business_name} cannot be used: ${v.reason}.`,
        code: 'webese_preview_invalid',
        targets: [x.id],
      });
    }
  }

  // Captures, voiceover and the finished MP4 all have to live somewhere a
  // worker and a platform can fetch. Name exactly what is missing.
  if (!isPublicStorageReady()) {
    return res.status(503).json({
      error: `Video storage is not configured. Set ${r2Missing().join(', ')} so the render has somewhere to read from and write to.`,
      code: 'missing_env',
      missing_env: r2Missing(),
    });
  }

  const notes = [];
  const missing = [];
  const wantVoice = body.voiceover !== false;
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voice = voiceSettings();
  const beats = script.beats.map(b => ({ ...b }));
  const stats = { generated: 0, reused: 0 };
  let voiceMode = 'none';

  if (!wantVoice) {
    notes.push('Voiceover skipped as requested; the video will have captions only.');
  } else if (!apiKey) {
    missing.push('ELEVENLABS_API_KEY');
    notes.push('ELEVENLABS_API_KEY is not set, so the video will render with kinetic captions and no voiceover.');
  } else {
    voiceMode = 'elevenlabs';
    const results = await mapLimit(beats, 3, async (beat) => {
      const text = String(beat.voiceover || '').trim();
      const hash = audioHash(text, voice.voiceId, voice.modelId);
      if (beat.audio_url && beat.audio_hash === hash) { stats.reused++; return null; }
      const mp3 = await synthesize(text, { apiKey, voiceId: voice.voiceId, modelId: voice.modelId });
      const url = await uploadToR2(`tiktok-makeover/${auth.userId}/${campaign.id}/vo-${beat.id}-${hash}.mp3`, mp3, 'audio/mpeg');
      if (!url) throw new Error('The voiceover was stored but has no public link (set R2_PUBLIC_BASE_URL).');
      beat.audio_url = url;
      beat.audio_hash = hash;
      stats.generated++;
      return null;
    });
    const failed = results.find(r => r && r.__error);
    if (failed) {
      // The key is set and the customer wanted a voice. Do not quietly ship a silent video.
      return res.status(502).json({
        error: `The voiceover could not be made: ${failed.__error} Fix it and try again, or render without voiceover.`,
        code: 'voiceover_failed',
      });
    }
  }
  if (voiceMode === 'none') beats.forEach(b => { delete b.audio_url; delete b.audio_hash; });

  const hook = await notifyWorker(campaign.id);
  const mode = process.env.RENDER_WEBHOOK_URL ? 'webhook' : 'queue';
  if (mode === 'webhook' && !hook.sent) notes.push(`The job is queued, but ${hook.error}. It will be picked up when the worker next polls.`);
  if (mode === 'queue') notes.push('Queued. Start a render worker (npm run worker in /remotion) to pick it up.');

  const nextScript = {
    ...script,
    beats,
    voice: { provider: voiceMode === 'elevenlabs' ? 'elevenlabs' : null, voice_id: voice.voiceId },
    render: { state: 'queued', mode, voiceover: voiceMode, requested_at: new Date().toISOString() },
  };
  const updated = await patchCampaign(campaign.id, { script_json: nextScript, status: 'rendering', video_url: null });
  if (!updated.ok || !updated.data || !updated.data[0]) return dbFailed(res, updated, 'queue the render');

  return res.json({
    ok: true,
    campaign: updated.data[0],
    render: nextScript.render,
    voiceover: stats,
    notes,
    missing_env: missing,
  });
});

module.exports.notifyWorker = notifyWorker;
