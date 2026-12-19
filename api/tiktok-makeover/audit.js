/**
 * api/tiktok-makeover/audit.js — TikTok SiteFlip: audit the candidate sites on
 * mobile, keep the three worst, and save them as the episode's targets.
 *
 * POST /api/tiktok-makeover/audit
 *   { campaign_id, targets: [{ website_url, business_name?, instagram_handle?,
 *       facebook_url?, tiktok_handle?, webese_preview_url? }, …] }   (3–10 sites)
 *
 * → { ok, campaign, targets[3], audited[], notes[], pagespeed_key }
 *
 * Each site gets a mobile PageSpeed Insights run (PAGESPEED_API_KEY; without
 * it the run is keyless and heavily rate-limited, and the result says so) and
 * a read of its live homepage. The three lowest scores become rank 1, 2 and 3
 * — rank 1, the worst, is the first roast in the video. Auditing again
 * replaces the previous targets and clears the script, video and post link,
 * because they were about different sites.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { validateTarget } = require('../_lib/safe-fetch.js');
const { auditSite, pickWorst } = require('../_lib/tiktok-makeover/audit.js');
const { toCandidate } = require('../_lib/tiktok-makeover/discover.js');
const {
  EPISODE_SIZE, guard, pagespeedKey, hostOf, mapLimit, buildDm, db, dbFailed, loadOwnedCampaign, patchCampaign,
} = require('../_lib/tiktok-makeover/shared.js');

const MAX_SITES = 10;
const CONCURRENCY = 5;
const AUDITABLE = ['draft', 'auditing', 'ready_to_render', 'ready_to_post', 'failed'];

module.exports = withFailureReporting('api/tiktok-makeover/audit', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-audit', max: 4 });
  if (!auth) return;

  const body = req.body || {};
  const campaign = await loadOwnedCampaign(res, auth, body.campaign_id);
  if (!campaign) return;
  if (!AUDITABLE.includes(campaign.status)) {
    return res.status(409).json({ error: `This episode is ${campaign.status.replace(/_/g, ' ')}; it cannot be re-audited now.`, code: 'campaign_busy' });
  }

  if (!Array.isArray(body.targets) || !body.targets.length) {
    return res.status(400).json({ error: 'Send the sites to audit as targets: [{ website_url, … }].', field: 'targets' });
  }

  const notes = [];
  const seen = new Set();
  const sites = [];
  for (const raw of body.targets.slice(0, 40)) {
    const c = raw && typeof raw === 'object' ? toCandidate(raw, 'manual') : null;
    if (!c) { notes.push('One entry had no usable website address and was skipped.'); continue; }
    const h = hostOf(c.website_url);
    if (seen.has(h)) continue;
    seen.add(h);
    // The same SSRF gate every other crawler in this API uses.
    const ok = await validateTarget(c.website_url);
    if (!ok.ok) { notes.push(`${c.business_name}: ${ok.reason}, skipped.`); continue; }
    sites.push(c);
  }
  if (sites.length > MAX_SITES) {
    notes.push(`Only the first ${MAX_SITES} sites were audited (each takes up to a minute).`);
    sites.length = MAX_SITES;
  }
  if (sites.length < EPISODE_SIZE) {
    return res.status(422).json({ error: `An episode needs ${EPISODE_SIZE} sites to compare; ${sites.length} usable ${sites.length === 1 ? 'was' : 'were'} sent.`, code: 'not_enough_sites', notes });
  }

  const psiKey = pagespeedKey();
  if (!psiKey) notes.push('PAGESPEED_API_KEY is not set: PageSpeed ran without a key, which Google rate-limits heavily. Scores may fall back to on-page checks only.');

  await patchCampaign(campaign.id, { status: 'auditing' });

  const results = await mapLimit(sites, CONCURRENCY, async (site) => ({ site, audit: await auditSite(site.website_url, { psiKey }) }));
  const audited = results.map((r, i) => (r && r.__error
    ? { site: sites[i], audit: { reachable: false, audit_score: 0, load_time_ms: 0, mobile_issues: [], data_quality: 'none', notes: [r.__error] } }
    : r));

  audited.forEach(a => { if (!a.audit.reachable) notes.push(`${a.site.business_name} would not load, so it cannot be featured.`); });
  const htmlOnly = audited.filter(a => a.audit.reachable && a.audit.data_quality === 'html_only').length;
  if (htmlOnly && psiKey) notes.push(`PageSpeed returned nothing for ${htmlOnly} site${htmlOnly === 1 ? '' : 's'}; those were scored from the live HTML alone.`);

  const worst = pickWorst(audited, EPISODE_SIZE);
  if (worst.length < EPISODE_SIZE) {
    await patchCampaign(campaign.id, { status: campaign.status === 'auditing' ? 'draft' : campaign.status });
    return res.status(422).json({
      error: `Only ${worst.length} of the sites could be audited — an episode needs ${EPISODE_SIZE}. Add more sites and try again.`,
      code: 'not_enough_reachable',
      notes,
      audited: audited.map(summary),
    });
  }

  // Replace the previous targets; the script/video/post were about them.
  const cleared = await db('DELETE', `/tiktok_makeover_targets?campaign_id=eq.${campaign.id}`);
  if (!cleared.ok) return dbFailed(res, cleared, 'clear the previous targets');

  const rows = worst.map(({ site, audit }, i) => ({
    campaign_id: campaign.id,
    business_name: site.business_name,
    website_url: site.website_url,
    webese_preview_url: site.webese_preview_url || null,
    instagram_handle: site.instagram_handle || null,
    facebook_url: site.facebook_url || null,
    tiktok_handle: site.tiktok_handle || null,
    audit_score: audit.audit_score,
    load_time_ms: audit.load_time_ms,
    mobile_issues: audit.mobile_issues,
    dm_status: 'pending',
    dm_message: buildDm({ businessName: site.business_name, city: campaign.city, niche: campaign.niche }),
    rank: i + 1,
  }));
  const saved = await db('POST', '/tiktok_makeover_targets', rows);
  if (!saved.ok || !saved.data) return dbFailed(res, saved, 'save the featured sites');

  const updated = await patchCampaign(campaign.id, {
    status: 'auditing', script_json: null, video_url: null, tiktok_post_url: null,
  });

  return res.json({
    ok: true,
    campaign: (updated.ok && updated.data && updated.data[0]) || { ...campaign, status: 'auditing' },
    targets: saved.data.slice().sort((a, b) => a.rank - b.rank),
    audited: audited.map(summary),
    notes,
    pagespeed_key: !!psiKey,
  });
});

function summary({ site, audit }) {
  return {
    business_name: site.business_name,
    website_url: site.website_url,
    reachable: audit.reachable,
    audit_score: audit.audit_score,
    load_time_ms: audit.load_time_ms,
    data_quality: audit.data_quality,
    issues: audit.mobile_issues.length,
  };
}
