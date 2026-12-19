/**
 * api/tiktok-makeover/generate-script.js — TikTok SiteFlip: write the 60-second
 * script, the caption, the location hashtags, the @tags, and the DM for each
 * featured business.
 *
 * POST /api/tiktok-makeover/generate-script   { campaign_id }
 *
 * → { ok, campaign, script, source: 'claude'|'template', warnings[],
 *     missing_env[], claude_error?, dm_messages[] }
 *
 * Claude (ANTHROPIC_API_KEY) writes the five beats from the real audit
 * numbers; script.js then forces the result onto the timeline. Without the
 * key, a template script is built from the same numbers and the response says
 * which variable would switch the model on.
 *
 * The DMs are not written by a model. They are the one fixed non-pitch
 * message, filled with each business's name:
 *   "Hey {business_name}, we featured your business in our {city} {niche}
 *    design makeover series today — thought you'd want to see! {post_url}"
 * {post_url} stays in the stored text until the episode is live; the DM queue
 * fills it in from the campaign when a message is copied.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { writeScript } = require('../_lib/tiktok-makeover/script.js');
const { voiceSettings } = require('../_lib/tiktok-makeover/voice.js');
const {
  EPISODE_SIZE, guard, buildDm, db, dbFailed, loadOwnedCampaign, loadTargets, patchCampaign,
} = require('../_lib/tiktok-makeover/shared.js');

const SCRIPTABLE = ['auditing', 'ready_to_render', 'ready_to_post', 'failed'];

module.exports = withFailureReporting('api/tiktok-makeover/generate-script', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-script', max: 6 });
  if (!auth) return;

  const campaign = await loadOwnedCampaign(res, auth, (req.body || {}).campaign_id);
  if (!campaign) return;
  if (!SCRIPTABLE.includes(campaign.status)) {
    const why = campaign.status === 'draft' ? 'Audit the sites first.' : `This episode is ${campaign.status.replace(/_/g, ' ')}.`;
    return res.status(409).json({ error: `A script cannot be written now. ${why}`, code: 'campaign_not_scriptable' });
  }

  const t = await loadTargets(campaign.id);
  if (!t.ok) return dbFailed(res, t, 'load the featured sites');
  const targets = t.data || [];
  if (targets.length !== EPISODE_SIZE) {
    return res.status(422).json({ error: `The episode needs ${EPISODE_SIZE} audited sites; it has ${targets.length}.`, code: 'targets_incomplete' });
  }

  const result = await writeScript({ city: campaign.city, niche: campaign.niche, targets });

  const script = {
    ...result.script,
    voice: { provider: process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : null, voice_id: voiceSettings().voiceId },
  };

  // Fresh DMs for every business, keeping each one's sent/copied status.
  const dmMessages = [];
  for (const target of targets) {
    const dm = buildDm({ businessName: target.business_name, city: campaign.city, niche: campaign.niche, postUrl: campaign.tiktok_post_url });
    const r = await db('PATCH', `/tiktok_makeover_targets?id=eq.${target.id}`, {
      // The stored copy always keeps {post_url}, so editing the post link later still works.
      dm_message: buildDm({ businessName: target.business_name, city: campaign.city, niche: campaign.niche }),
    });
    if (!r.ok) return dbFailed(res, r, 'save the DM messages');
    dmMessages.push({ target_id: target.id, business_name: target.business_name, dm_message: dm });
  }

  // A new script means the old voiceover and video describe different words.
  const updated = await patchCampaign(campaign.id, {
    script_json: script, status: 'ready_to_render', video_url: null,
  });
  if (!updated.ok || !updated.data || !updated.data[0]) return dbFailed(res, updated, 'save the script');

  return res.json({
    ok: true,
    campaign: updated.data[0],
    script,
    source: result.source,
    warnings: result.warnings,
    missing_env: result.missing_env || [],
    claude_error: result.claude_error,
    dm_messages: dmMessages,
  });
});
