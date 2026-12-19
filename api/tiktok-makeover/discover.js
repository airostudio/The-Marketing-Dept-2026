/**
 * api/tiktok-makeover/discover.js — TikTok SiteFlip: find local businesses with
 * a live website and a social presence, and open (or reuse) the episode they
 * belong to.
 *
 * POST /api/tiktok-makeover/discover
 *   { city, niche, count?, campaign_id?, manual?, manual_rows?, require_social? }
 *
 *   count          how many candidates to return for auditing (3–12, default 9)
 *   campaign_id    reuse an existing episode instead of opening a new one
 *   manual         your own sites: an array of { website_url, business_name?,
 *                  instagram_handle?, facebook_url?, tiktok_handle?,
 *                  webese_preview_url? }, or a string of CSV / one URL per line
 *   manual_rows    more of your own sites as an array of records, kept separate from a
 *                  pasted `manual` string
 *   require_social drop directory results with no Instagram/Facebook/TikTok link
 *                  (default true; manual entries are always kept)
 *
 * → { ok, campaign, candidates[], provider, stats, notes[], missing_env[] }
 *
 * Sources: Outscraper (OUTSCRAPER_API_KEY) → Google Places (GOOGLE_PLACES_API_KEY)
 * → manual entries only. With neither key the endpoint still works: it opens the
 * episode, tells the studio which variables would enable search, and takes the
 * manual list.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { discover, parseManualInput } = require('../_lib/tiktok-makeover/discover.js');
const { guard, cleanText, db, dbFailed, loadOwnedCampaign } = require('../_lib/tiktok-makeover/shared.js');

const REOPENABLE = ['draft', 'auditing', 'ready_to_render', 'ready_to_post', 'failed'];

module.exports = withFailureReporting('api/tiktok-makeover/discover', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-discover', max: 6 });
  if (!auth) return;

  const body = req.body || {};
  const city = cleanText(body.city, 80);
  const niche = cleanText(body.niche, 80);
  if (!city) return res.status(400).json({ error: 'Enter a city.', field: 'city' });
  if (!niche) return res.status(400).json({ error: 'Enter a niche, like "plumbers" or "dentists".', field: 'niche' });

  let manual = [];
  if (typeof body.manual === 'string') manual = parseManualInput(body.manual);
  else if (Array.isArray(body.manual)) manual = body.manual.filter(m => m && typeof m === 'object').slice(0, 40);
  // Typed rows travel apart from pasted text so a CSV header never reinterprets them.
  if (Array.isArray(body.manual_rows)) manual = manual.concat(body.manual_rows.filter(m => m && typeof m === 'object').slice(0, 40)).slice(0, 80);

  // Open or reuse the episode first, so the studio has something to attach the
  // audit to even when the search itself finds nothing.
  let campaign;
  if (body.campaign_id) {
    campaign = await loadOwnedCampaign(res, auth, body.campaign_id);
    if (!campaign) return;
    if (!REOPENABLE.includes(campaign.status)) {
      return res.status(409).json({ error: `This episode is ${campaign.status.replace(/_/g, ' ')}; start a new one to search again.`, code: 'campaign_busy' });
    }
  } else {
    const created = await db('POST', '/tiktok_makeover_campaigns', {
      user_id: auth.userId,
      title: `${niche} makeover — ${city}`.slice(0, 160),
      city,
      niche,
      status: 'draft',
    });
    if (!created.ok || !created.data || !created.data[0]) return dbFailed(res, created, 'open a new episode');
    campaign = created.data[0];
  }

  const found = await discover({ city, niche, count: body.count, manual, requireSocial: body.require_social !== false });

  const missing = [];
  if (found.provider === 'manual') missing.push('OUTSCRAPER_API_KEY or GOOGLE_PLACES_API_KEY');

  return res.json({
    ok: true,
    campaign,
    provider: found.provider,
    candidates: found.candidates,
    stats: found.stats,
    notes: found.notes,
    provider_error: found.provider_error,
    needs_manual: found.candidates.length < 3,
    missing_env: missing,
  });
});
