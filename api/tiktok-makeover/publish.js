/**
 * api/tiktok-makeover/publish.js — TikTok SiteFlip: push the rendered video to
 * TikTok (primary) and, optionally, Instagram Reels and X, through the same
 * adapters the rest of Audema publishes with (api/publish-social-post.js).
 *
 * POST /api/tiktok-makeover/publish
 *   { campaign_id, caption?, hashtags?, cross_post?: { instagram?, x? } }
 *   { campaign_id, post_url }        — record the live TikTok link only (no publishing)
 *
 * → { ok, campaign, results: { tiktok, instagram?, x? }, missing_env[], notes[] }
 *
 * Each platform answers for itself. An unconnected platform is reported with
 * the variables that would connect it and does not stop the others; the
 * episode only becomes 'published' when at least one platform accepted it.
 *
 * TikTok accepts a post asynchronously and does not return its URL, so the
 * live link has to be pasted back in (the second form above). That link is
 * what the zero-pitch DMs carry.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { publishPost } = require('../publish-social-post.js');
const { cleanHashtags } = require('../_lib/tiktok-makeover/script.js');
const {
  guard, cleanText, dbFailed, loadOwnedCampaign, patchCampaign,
} = require('../_lib/tiktok-makeover/shared.js');

const PUBLISHABLE = ['ready_to_post', 'published', 'failed'];

/** A TikTok / Instagram / Reel / video link, or '' — only https links are kept. */
function cleanPostUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch { return ''; }
}

function composeCaption(caption, tags, hashtags) {
  const parts = [String(caption || '').trim()];
  if (tags && tags.length) parts.push(tags.join(' '));
  const tagLine = (hashtags || []).map(h => `#${h}`).join(' ');
  if (tagLine) parts.push(tagLine);
  return parts.filter(Boolean).join('\n\n');
}

module.exports = withFailureReporting('api/tiktok-makeover/publish', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-publish', max: 6 });
  if (!auth) return;

  const body = req.body || {};
  const campaign = await loadOwnedCampaign(res, auth, body.campaign_id);
  if (!campaign) return;

  // ── Record the live link (after posting by hand, or after TikTok finished processing) ──
  if (body.post_url !== undefined && body.caption === undefined && !body.cross_post) {
    const url = cleanPostUrl(body.post_url);
    if (body.post_url && !url) return res.status(400).json({ error: 'Paste the full https:// link to the TikTok post.', field: 'post_url' });
    const fields = { tiktok_post_url: url || null };
    // A link pasted for an episode that has a video means it is live.
    if (url && campaign.video_url && campaign.status !== 'published') fields.status = 'published';
    const updated = await patchCampaign(campaign.id, fields);
    if (!updated.ok || !updated.data || !updated.data[0]) return dbFailed(res, updated, 'save the post link');
    return res.json({ ok: true, campaign: updated.data[0], results: {}, missing_env: [], notes: url ? [] : ['Post link cleared.'] });
  }

  if (!PUBLISHABLE.includes(campaign.status) || !campaign.video_url) {
    return res.status(409).json({
      error: campaign.video_url ? `This episode is ${campaign.status.replace(/_/g, ' ')} and cannot be published yet.` : 'There is no rendered video to publish yet. Render the episode first.',
      code: 'not_ready_to_publish',
    });
  }
  if (!/^https:\/\//i.test(campaign.video_url)) {
    return res.status(422).json({ error: 'The video has no public https link, which TikTok and Instagram need to fetch it.', code: 'video_not_public' });
  }

  const script = campaign.script_json || {};
  const caption = cleanText(body.caption !== undefined ? body.caption : script.caption, 600);
  if (!caption) return res.status(400).json({ error: 'Write a caption first.', field: 'caption' });
  const hashtags = cleanHashtags(body.hashtags !== undefined ? body.hashtags : script.hashtags, campaign.city, campaign.niche);
  const tags = script.tags || { tiktok: [], instagram: [] };
  const cross = body.cross_post && typeof body.cross_post === 'object' ? body.cross_post : {};

  const targets = [{ key: 'tiktok', platform: 'TikTok', tags: tags.tiktok }];
  if (cross.instagram) targets.push({ key: 'instagram', platform: 'Instagram', tags: tags.instagram });
  if (cross.x) targets.push({ key: 'x', platform: 'Twitter/X', tags: [] });

  // Sequential: TikTok is the primary and answers fast; Instagram can wait
  // ~90 s for Meta to ingest the video and should not hold the others up.
  const results = {};
  for (const t of targets) {
    results[t.key] = await publishPost({
      platform: t.platform,
      headline: caption.slice(0, 90),
      body: composeCaption(caption, t.tags, t.key === 'x' ? hashtags.slice(0, 4) : hashtags),
      videoUrl: campaign.video_url,
    });
  }

  const missing = [];
  const notes = [];
  for (const t of targets) {
    const r = results[t.key];
    if (r.status === 'not_connected') {
      const m = /missing Vercel env var\(s\): ([^.]+)\./.exec(r.error || '');
      if (m) missing.push(...m[1].split(',').map(x => x.trim()));
      notes.push(`${t.platform} is not connected.`);
    } else if (!r.success) {
      notes.push(`${t.platform}: ${r.error}`);
    }
  }

  const accepted = Object.values(results).some(r => r.success);
  const failed = Object.values(results).some(r => r.status === 'failed');

  let status = campaign.status;
  if (accepted) status = 'published';
  else if (failed) status = 'failed';

  const stamp = new Date().toISOString();
  const publish = { ...(script.publish || {}), at: stamp, results: {} };
  for (const [k, r] of Object.entries(results)) {
    publish.results[k] = { status: r.status, success: !!r.success, platformPostId: r.platformPostId || null, url: r.url || null, error: r.error || null, at: stamp };
  }
  const updated = await patchCampaign(campaign.id, {
    status,
    script_json: { ...script, caption, hashtags, publish },
    // An Instagram/X permalink is a real post link too, but TikTok is the one the DMs carry.
    ...(results.tiktok && results.tiktok.url ? { tiktok_post_url: results.tiktok.url } : {}),
  });
  if (!updated.ok || !updated.data || !updated.data[0]) return dbFailed(res, updated, 'record the result');

  if (accepted && results.tiktok && results.tiktok.success && !updated.data[0].tiktok_post_url) {
    notes.push('TikTok accepted the video and is processing it. When it is live, paste its link into the post-link box so the DMs carry it.');
  }

  return res.json({ ok: true, campaign: updated.data[0], results, missing_env: [...new Set(missing)], notes });
});

module.exports.cleanPostUrl = cleanPostUrl;
module.exports.composeCaption = composeCaption;
