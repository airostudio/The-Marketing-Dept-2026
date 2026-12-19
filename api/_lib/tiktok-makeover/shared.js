/**
 * api/_lib/tiktok-makeover/shared.js — what every TikTok SiteFlip route needs:
 * the capability/env report, the "is this campaign yours" check, the one
 * exact DM template, and the small normalisers for handles and URLs.
 *
 * Not a Vercel route; api/_lib/ is excluded from routing.
 *
 * Nothing here calls a paid service. The routes that do (discover, audit,
 * generate-script, render, publish) each call requireUser() first and use this
 * module only for the plumbing around that.
 */

'use strict';

const { sbRest, isUuid } = require('../supabase-rest.js');
const { isR2Configured } = require('../r2.js');
const { requireUser } = require('../require-user.js');
const { rateLimited } = require('../rate-limit.js');

/** The five episode beats. Seconds on the 60-second timeline. */
const BEATS = [
  { id: 'hook',  start: 0,  end: 4,  maxWords: 12, label: 'Hook' },
  { id: 'site1', start: 4,  end: 20, maxWords: 42, label: 'Site #1' },
  { id: 'site2', start: 20, end: 36, maxWords: 42, label: 'Site #2' },
  { id: 'site3', start: 36, end: 52, maxWords: 42, label: 'Site #3' },
  { id: 'cta',   start: 52, end: 60, maxWords: 22, label: 'CTA' },
];

const CAMPAIGN_STATUSES = ['draft', 'auditing', 'ready_to_render', 'rendering', 'ready_to_post', 'published', 'failed'];
const DM_STATUSES = ['pending', 'copied', 'sent'];

/** The episode is always the three worst sites. */
const EPISODE_SIZE = 3;

/** The non-pitch DM. The only thing that varies is who it is for; {post_url} is filled when the episode is live. */
const DM_TEMPLATE = 'Hey {business_name}, we featured your business in our {city} {niche} design makeover series today — thought you\'d want to see! {post_url}';

/**
 * The DM for one featured business. `{post_url}` is deliberately left in place
 * when postUrl is empty: the post does not exist until the video is published,
 * and the copy button fills it in from the campaign at the moment of copying.
 */
function buildDm({ businessName, city, niche, postUrl }) {
  // split/join, not replace(): a business called "Joe's $& Sons" must not be
  // read as a replacement pattern.
  return DM_TEMPLATE
    .split('{business_name}').join(String(businessName || '').trim())
    .split('{city}').join(String(city || '').trim())
    .split('{niche}').join(String(niche || '').trim())
    .split('{post_url}').join(postUrl ? String(postUrl).trim() : '{post_url}');
}

/** Fill {post_url} in a stored DM. */
function fillDm(dmMessage, postUrl) {
  if (!postUrl) return String(dmMessage || '');
  return String(dmMessage || '').split('{post_url}').join(String(postUrl).trim());
}

/** First configured name of a set of aliases, or ''. */
function firstEnv(...names) {
  for (const n of names) if (process.env[n]) return process.env[n];
  return '';
}

/** The PageSpeed key. The repo's older name is accepted so one key serves every tool. */
function pagespeedKey() {
  return firstEnv('PAGESPEED_API_KEY', 'GOOGLE_PAGESPEED_API_KEY');
}

function r2Missing() {
  return ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_PUBLIC_BASE_URL']
    .filter(n => !process.env[n]);
}

/** Storage that can hand back a public link — the render worker and the platforms both need one. */
function isPublicStorageReady() {
  return isR2Configured() && !!process.env.R2_PUBLIC_BASE_URL;
}

function tiktokConfigured() {
  return !!(process.env.TIKTOK_ACCESS_TOKEN ||
    (process.env.TIKTOK_REFRESH_TOKEN && process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET));
}

/**
 * What is and is not configured, by capability. Names of variables and
 * true/false only — never a value. This is what the studio shows as the
 * "add these keys" banner, so every message names the exact variable.
 */
function capabilityReport() {
  const outscraper = !!process.env.OUTSCRAPER_API_KEY;
  const places = !!process.env.GOOGLE_PLACES_API_KEY;
  const caps = {
    discovery: {
      ready: outscraper || places,
      provider: outscraper ? 'outscraper' : (places ? 'google_places' : 'manual'),
      missing: outscraper || places ? [] : ['OUTSCRAPER_API_KEY or GOOGLE_PLACES_API_KEY'],
      fallback: 'Paste or upload your own list of sites (manual / CSV) — works with no keys.',
    },
    audit: {
      ready: !!pagespeedKey(),
      missing: pagespeedKey() ? [] : ['PAGESPEED_API_KEY'],
      fallback: 'Runs keyless against PageSpeed Insights (heavily rate-limited), plus on-page checks of the live HTML.',
    },
    script: {
      ready: !!process.env.ANTHROPIC_API_KEY,
      missing: process.env.ANTHROPIC_API_KEY ? [] : ['ANTHROPIC_API_KEY'],
      fallback: 'A deterministic template script built from the audit numbers.',
    },
    voiceover: {
      ready: !!process.env.ELEVENLABS_API_KEY,
      missing: process.env.ELEVENLABS_API_KEY ? [] : ['ELEVENLABS_API_KEY'],
      fallback: 'The video renders with kinetic captions only (no voiceover).',
    },
    storage: {
      ready: isPublicStorageReady(),
      missing: r2Missing(),
      fallback: null,
    },
    render: {
      ready: !!process.env.RENDER_WEBHOOK_URL,
      mode: process.env.RENDER_WEBHOOK_URL ? 'webhook' : 'queue',
      missing: [],
      note: process.env.RENDER_WEBHOOK_URL
        ? 'Renders are pushed to your render worker.'
        : 'Renders wait in the queue until a render worker picks them up: run `npm run worker` in /remotion (see docs/tiktok-siteflip-setup.md).',
    },
    tiktok: {
      ready: tiktokConfigured(),
      missing: tiktokConfigured() ? [] : ['TIKTOK_ACCESS_TOKEN (or TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET + TIKTOK_REFRESH_TOKEN)'],
      fallback: 'Download the MP4 and post it by hand, then paste the post link in.',
    },
    instagram: {
      ready: !!(process.env.INSTAGRAM_USER_ID && (process.env.INSTAGRAM_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN)),
      missing: ['INSTAGRAM_USER_ID', 'INSTAGRAM_ACCESS_TOKEN'].filter(n => !(n === 'INSTAGRAM_ACCESS_TOKEN'
        ? (process.env.INSTAGRAM_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN) : process.env[n])),
      fallback: null,
    },
    x: {
      ready: !!process.env.TWITTER_USER_ACCESS_TOKEN,
      missing: process.env.TWITTER_USER_ACCESS_TOKEN ? [] : ['TWITTER_USER_ACCESS_TOKEN'],
      fallback: null,
    },
  };
  return caps;
}

/** Plain-text hostname for display and de-duplication; '' when it is not a URL. */
function hostOf(raw) {
  try { return new URL(raw).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}

/** "https://x.com/a?b#c" from "x.com/a?b#c"; null when it is not a web address. Fragments are dropped. */
function normaliseUrl(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname || !u.hostname.includes('.')) return null;
  if (u.username || u.password) return null;
  u.hash = '';
  return u.toString();
}

/** Instagram/TikTok handle without the @, from a handle or a profile URL; null when it is not one. */
function normaliseHandle(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const m = s.match(/(?:instagram|tiktok)\.com\/@?([A-Za-z0-9._]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(s) ? s : null;
}

/** A Facebook page URL, or null when it is not one. */
function normaliseFacebook(raw) {
  const url = normaliseUrl(raw);
  if (!url) return null;
  const u = new URL(url);
  if (!/(^|\.)(facebook|fb)\.com$/i.test(u.hostname)) return null;
  const path = u.pathname.replace(/\/+$/, '');
  if (!path || path === '/') return null;
  return `https://www.facebook.com${path}${u.pathname === '/profile.php' ? u.search : ''}`;
}

/** A readable business name from a hostname, for manual lists that only give URLs. */
function nameFromHost(host) {
  const base = String(host || '').replace(/^www\./i, '').split('.')[0] || '';
  const words = base.split(/[-_]+/).filter(Boolean);
  return words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || host;
}

/** Trim a free-text field to a sane size and strip control characters. */
function cleanText(raw, max = 200) {
  // eslint-disable-next-line no-control-regex
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Run fn over items with at most `limit` in flight, keeping result order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { __error: e && e.message ? e.message : String(e) }; }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

function supabaseEnv() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? { url, key } : null;
}

/** Thin wrapper so the routes read as `db('GET', '/table?…')`. */
function db(method, path, body) {
  const env = supabaseEnv();
  if (!env) return Promise.resolve({ ok: false, status: 500, data: { message: 'Supabase is not configured' } });
  return sbRest(env.url, env.key, method, path, body);
}

/**
 * Answer a failed database call. A missing table is by far the most common
 * first-run failure (the migration was not run), so it gets its own message
 * instead of a PostgREST code the customer cannot act on.
 */
function dbFailed(res, result, what) {
  const code = result && result.data && (result.data.code || '');
  const msg = result && result.data && (result.data.message || '');
  if (['42P01', 'PGRST205', 'PGRST204'].includes(code) || /does not exist|schema cache/i.test(msg)) {
    return res.status(503).json({
      error: 'The TikTok SiteFlip tables are not installed yet. Run supabase-tiktok-makeover.sql in the Supabase SQL editor (or the full supabase-install-all.sql).',
      code: 'migration_missing',
    });
  }
  return res.status(502).json({ error: `Could not ${what}${msg ? ` (${String(msg).slice(0, 160)})` : ''}.`, code: 'database_error' });
}

/**
 * Load a campaign that belongs to the caller, or answer the request and
 * return null. The API writes with the service role, which ignores RLS, so
 * this check — user_id in the query itself — is the access control.
 */
async function loadOwnedCampaign(res, auth, campaignId) {
  if (!isUuid(campaignId)) {
    res.status(400).json({ error: 'campaign_id is required (a uuid).', field: 'campaign_id' });
    return null;
  }
  const r = await db('GET', `/tiktok_makeover_campaigns?id=eq.${campaignId}&user_id=eq.${auth.userId}&select=*&limit=1`);
  if (!r.ok) { dbFailed(res, r, 'load the campaign'); return null; }
  if (!r.data || !r.data[0]) {
    res.status(404).json({ error: 'That episode was not found.', code: 'campaign_not_found' });
    return null;
  }
  return r.data[0];
}

async function loadTargets(campaignId) {
  return db('GET', `/tiktok_makeover_targets?campaign_id=eq.${campaignId}&select=*&order=rank.asc`);
}

/** Update a campaign (service role). Returns the sbRest result; data[0] is the new row. */
function patchCampaign(campaignId, fields) {
  return db('PATCH', `/tiktok_makeover_campaigns?id=eq.${campaignId}`, fields);
}

/**
 * The front door every SiteFlip route goes through: method check, signed-in
 * caller, burst limit. Returns the auth object, or null once it has answered.
 * Every route spends the account's money (Outscraper, PageSpeed, Claude,
 * ElevenLabs, R2, the connected social accounts), so none of them is open.
 */
async function guard(req, res, { name, max, method = 'POST' }) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== method) {
    res.status(405).json({ error: 'Method not allowed' });
    return null;
  }
  const auth = await requireUser(req, res);
  if (!auth) return null;
  if (rateLimited(req, res, { name, max, windowMs: 60 * 1000, auth })) return null;
  return auth;
}

/** A readable list: "A, B and C". */
function listWords(items) {
  const a = items.filter(Boolean);
  if (a.length <= 1) return a.join('');
  return `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
}

module.exports = {
  BEATS, CAMPAIGN_STATUSES, DM_STATUSES, EPISODE_SIZE, DM_TEMPLATE,
  buildDm, fillDm,
  firstEnv, pagespeedKey, r2Missing, isPublicStorageReady, tiktokConfigured, capabilityReport,
  hostOf, normaliseUrl, normaliseHandle, normaliseFacebook, nameFromHost, cleanText, mapLimit, listWords,
  supabaseEnv, db, dbFailed, loadOwnedCampaign, loadTargets, patchCampaign, guard,
};
