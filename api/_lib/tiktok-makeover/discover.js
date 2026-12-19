/**
 * api/_lib/tiktok-makeover/discover.js — find local businesses that have a
 * live website AND a social presence, so a featured site can be DM'd.
 *
 * Three sources, in the order they are tried:
 *
 *   1. Outscraper Google Maps search      (OUTSCRAPER_API_KEY)
 *   2. Google Places API (New) text search (GOOGLE_PLACES_API_KEY — the same key Blade uses)
 *   3. Manual list: pasted URLs or CSV     (no key; always available)
 *
 * Manual entries are merged in whichever source ran, so a customer can top up
 * a search with the one local site they already know is terrible.
 *
 * Every candidate's homepage is fetched through safe-fetch (so a hostile
 * website value cannot aim this server at its own network). That one fetch
 * does two jobs: it proves the site is live, and it is where Instagram /
 * Facebook / TikTok links are read from when the directory did not supply them.
 */

'use strict';

const { safeFetchText } = require('../safe-fetch.js');
const { searchPlaces } = require('../places-search.js');
const {
  hostOf, normaliseUrl, normaliseHandle, normaliseFacebook, nameFromHost, cleanText, mapLimit,
} = require('./shared.js');

/** Hosts that are a profile or a directory listing, not a business's own website. */
const NOT_A_WEBSITE = [
  'facebook.com', 'fb.com', 'instagram.com', 'tiktok.com', 'twitter.com', 'x.com', 'linkedin.com', 'youtube.com',
  'yelp.com', 'tripadvisor.com', 'google.com', 'goo.gl', 'maps.app.goo.gl', 'linktr.ee', 'yellowpages.com',
  'booking.com', 'opentable.com', 'mapquest.com', 'bbb.org', 'angi.com', 'thumbtack.com', 'houzz.com',
];

function isRealWebsiteHost(host) {
  if (!host) return false;
  return !NOT_A_WEBSITE.some(h => host === h || host.endsWith(`.${h}`));
}

/** Instagram paths that are content or product pages, not a profile. */
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv', 'share', 'about', 'developer', 'direct', 'web', 'legal', 'privacy']);
const FB_RESERVED = new Set(['sharer', 'sharer.php', 'share', 'share.php', 'plugins', 'tr', 'dialog', 'login', 'login.php', 'policies', 'help', 'legal', 'privacy', 'watch', 'groups', 'events', 'hashtag', 'photo', 'photo.php', 'video', 'reel', 'permalink.php', 'story.php']);

/**
 * Social profiles linked from a page. Only links — a word "Instagram" in the
 * text proves nothing about which account it is.
 *
 * @param {string} html
 * @returns {{instagram_handle: string|null, facebook_url: string|null, tiktok_handle: string|null}}
 */
function extractSocials(html) {
  const text = String(html || '');
  const out = { instagram_handle: null, facebook_url: null, tiktok_handle: null };

  for (const m of text.matchAll(/instagram\.com\/([A-Za-z0-9._]{1,30})(?=[/?#"'\s<>\\]|$)/gi)) {
    if (IG_RESERVED.has(m[1].toLowerCase())) continue;
    out.instagram_handle = normaliseHandle(m[1]);
    if (out.instagram_handle) break;
  }
  for (const m of text.matchAll(/tiktok\.com\/@([A-Za-z0-9._]{1,30})(?=[/?#"'\s<>\\]|$)/gi)) {
    out.tiktok_handle = normaliseHandle(m[1]);
    if (out.tiktok_handle) break;
  }
  for (const m of text.matchAll(/(?:facebook|fb)\.com\/((?:profile\.php\?id=\d+)|(?:[A-Za-z0-9.\-_%]{3,}(?:\/[A-Za-z0-9.\-_%]+)?))(?=[/?#"'\s<>\\]|$)/gi)) {
    const first = m[1].split('/')[0].toLowerCase();
    if (FB_RESERVED.has(first)) continue;
    out.facebook_url = normaliseFacebook(`https://www.facebook.com/${m[1]}`);
    if (out.facebook_url) break;
  }
  return out;
}

/**
 * Parse pasted CSV or one-URL-per-line text into manual candidates.
 *
 * Accepts a header row (business_name/name, website_url/website/url/site,
 * instagram[_handle], facebook[_url], tiktok[_handle], webese[_preview_url])
 * or, with no header, bare lines of `url` or `Name, url, instagram, …`.
 * Quoted fields may contain commas.
 */
function parseManualInput(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return [];

  const splitRow = (line) => {
    const cells = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',' || ch === '\t') { cells.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  };

  const FIELD = {
    business_name: ['business_name', 'business', 'name', 'company'],
    website_url: ['website_url', 'website', 'url', 'site', 'web'],
    instagram_handle: ['instagram_handle', 'instagram', 'ig'],
    facebook_url: ['facebook_url', 'facebook', 'fb'],
    tiktok_handle: ['tiktok_handle', 'tiktok'],
    webese_preview_url: ['webese_preview_url', 'webese', 'preview', 'preview_url', 'redesign'],
  };

  const first = splitRow(lines[0]).map(c => c.toLowerCase().replace(/[^a-z_]/g, ''));
  const hasHeader = first.some(c => Object.values(FIELD).some(names => names.includes(c))) &&
    !first.some(c => /^https?:/.test(c));

  let columns;
  let rows;
  if (hasHeader) {
    columns = first.map(c => Object.keys(FIELD).find(k => FIELD[k].includes(c)) || null);
    rows = lines.slice(1).map(splitRow);
  } else {
    rows = lines.map(splitRow);
    // Headerless: a lone cell is a URL; otherwise the column holding the URL
    // decides what is around it — name before it, handles after.
    columns = null;
  }

  const out = [];
  for (const cells of rows) {
    const rec = {};
    if (columns) {
      cells.forEach((v, i) => { if (columns[i]) rec[columns[i]] = v; });
    } else {
      const urlAt = cells.findIndex(c => normaliseUrl(c) && /[./]/.test(c) && !/\s/.test(c));
      if (urlAt === -1) continue;
      rec.website_url = cells[urlAt];
      if (urlAt > 0) rec.business_name = cells[0];
      const rest = cells.slice(urlAt + 1);
      if (rest[0]) rec.instagram_handle = rest[0];
      if (rest[1]) rec.facebook_url = rest[1];
      if (rest[2]) rec.tiktok_handle = rest[2];
      if (rest[3]) rec.webese_preview_url = rest[3];
    }
    out.push(rec);
  }
  return out;
}

/**
 * One loosely-typed record (from the UI, a CSV or a provider) → a candidate,
 * or null when it has no usable website.
 */
function toCandidate(rec, source) {
  const website = normaliseUrl(rec.website_url || rec.website || rec.site || rec.url);
  if (!website) return null;
  const host = hostOf(website);
  if (!isRealWebsiteHost(host)) return null;
  return {
    business_name: cleanText(rec.business_name || rec.name, 120) || nameFromHost(host),
    website_url: website,
    instagram_handle: normaliseHandle(rec.instagram_handle || rec.instagram),
    facebook_url: normaliseFacebook(rec.facebook_url || rec.facebook),
    tiktok_handle: normaliseHandle(rec.tiktok_handle || rec.tiktok),
    webese_preview_url: normaliseUrl(rec.webese_preview_url || rec.webese) || null,
    address: cleanText(rec.address, 200) || null,
    rating: typeof rec.rating === 'number' ? rec.rating : null,
    source,
  };
}

/**
 * Outscraper Google Maps search. Sync mode first; if Outscraper answers
 * "Pending" it is polled for up to ~45 s.
 *
 * @returns {Promise<Array<object>>} raw place records
 */
async function searchOutscraper(apiKey, query, limit, deps = {}) {
  const f = deps.fetch || fetch;
  const url = new URL('https://api.app.outscraper.com/maps/search-v3');
  url.searchParams.set('query', query);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('async', 'false');
  url.searchParams.set('language', 'en');
  const headers = { 'X-API-KEY': apiKey, Accept: 'application/json' };

  let res = await f(url.toString(), { headers, signal: AbortSignal.timeout(45000) });
  let body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((body && (body.errorMessage || body.error || body.message)) || `Outscraper error ${res.status}`);
    err.status = res.status === 401 || res.status === 402 || res.status === 403 ? res.status : 502;
    throw err;
  }

  // Async hand-off: poll the results location.
  const deadline = Date.now() + 45000;
  while (body && String(body.status).toLowerCase() === 'pending' && body.results_location && Date.now() < deadline) {
    await (deps.sleep ? deps.sleep(3000) : new Promise(r => setTimeout(r, 3000)));
    res = await f(body.results_location, { headers, signal: AbortSignal.timeout(20000) });
    body = await res.json().catch(() => null);
  }
  if (!body || String(body.status).toLowerCase() === 'pending') {
    const err = new Error('Outscraper is still working on that search. Try again in a minute.');
    err.status = 504;
    throw err;
  }
  // data: [[place, place, …]] — one inner array per query.
  const rows = Array.isArray(body.data) ? body.data.flat() : [];
  return rows.filter(r => r && typeof r === 'object');
}

function outscraperToRecord(r) {
  return {
    name: r.name,
    website: r.site || r.website,
    address: r.full_address || r.address,
    rating: typeof r.rating === 'number' ? r.rating : null,
    instagram: r.instagram,
    facebook: r.facebook,
    tiktok: r.tiktok,
    business_status: r.business_status,
  };
}

/**
 * Fetch a candidate's homepage: proves it is live and finds its social links.
 * Never throws — a dead site is a result, not an error.
 */
async function inspectSite(candidate, deps = {}) {
  const get = deps.safeFetchText || safeFetchText;
  try {
    const page = await get(candidate.website_url, {
      timeoutMs: 9000,
      maxBytes: 700 * 1024,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AudemaSiteFlip/1.0; +https://audema.com)', Accept: 'text/html,application/xhtml+xml' },
    });
    const live = page.status >= 200 && page.status < 400;
    const found = live ? extractSocials(page.text) : { instagram_handle: null, facebook_url: null, tiktok_handle: null };
    return {
      ...candidate,
      live,
      http_status: page.status,
      final_url: page.url || candidate.website_url,
      instagram_handle: candidate.instagram_handle || found.instagram_handle,
      facebook_url: candidate.facebook_url || found.facebook_url,
      tiktok_handle: candidate.tiktok_handle || found.tiktok_handle,
    };
  } catch (e) {
    return { ...candidate, live: false, http_status: 0, final_url: candidate.website_url, error: cleanText(e && e.message, 160) };
  }
}

function hasSocial(c) {
  return !!(c.instagram_handle || c.facebook_url || c.tiktok_handle);
}

/**
 * Discover candidates.
 *
 * @param {object} opts
 * @param {string} opts.city
 * @param {string} opts.niche
 * @param {number} [opts.count]           candidates to return for auditing (3–12)
 * @param {Array<object>} [opts.manual]   manual records, already parsed
 * @param {boolean} [opts.requireSocial]  drop sites with no Instagram/Facebook/TikTok link (default true)
 * @param {object} [deps]                 injected for tests: fetch, searchPlaces, safeFetchText, sleep
 */
async function discover({ city, niche, count = 9, manual = [], requireSocial = true }, deps = {}) {
  const want = Math.max(3, Math.min(12, Number(count) || 9));
  const notes = [];
  const outscraperKey = process.env.OUTSCRAPER_API_KEY;
  const placesKey = process.env.GOOGLE_PLACES_API_KEY;
  const query = `${niche} in ${city}`;

  let provider = 'manual';
  let raw = [];
  let providerError = null;

  // Over-fetch: most listings have no website and many that do have no socials.
  const poolSize = Math.min(30, want * 3);

  if (outscraperKey) {
    provider = 'outscraper';
    try {
      raw = (await searchOutscraper(outscraperKey, query, poolSize, deps)).map(outscraperToRecord);
    } catch (e) {
      providerError = { provider, message: e.message, status: e.status || 502 };
    }
  } else if (placesKey) {
    provider = 'google_places';
    const search = deps.searchPlaces || searchPlaces;
    try {
      let token = null;
      for (let page = 0; page < 3 && raw.length < poolSize; page++) {
        const { results, nextPageToken } = await search(placesKey, token ? { pageToken: token } : { textQuery: query });
        raw.push(...results.filter(p => !p.businessStatus || p.businessStatus === 'OPERATIONAL'));
        token = nextPageToken;
        if (!token) break;
      }
    } catch (e) {
      providerError = { provider, message: e.message, status: e.status || 502 };
    }
  }

  if (providerError) notes.push(`${providerError.provider === 'outscraper' ? 'Outscraper' : 'Google Places'} search failed: ${providerError.message}. Showing your manual entries only.`);
  if (!outscraperKey && !placesKey) notes.push('No directory key is set (OUTSCRAPER_API_KEY or GOOGLE_PLACES_API_KEY), so only your manual list is used.');

  const seen = new Set();
  const candidates = [];
  const push = (c) => {
    if (!c) return;
    const h = hostOf(c.website_url);
    if (!h || seen.has(h)) return;
    seen.add(h);
    candidates.push(c);
  };
  // Manual entries first: the customer chose them on purpose.
  manual.forEach(m => push(toCandidate(m, 'manual')));
  const manualCount = candidates.length;
  raw.forEach(r => push(toCandidate(r, provider)));

  const listingsWithoutSite = raw.length - (candidates.length - manualCount);

  const inspected = await mapLimit(candidates, 6, c => inspectSite(c, deps));
  const checked = inspected.map((r, i) => (r && r.__error ? { ...candidates[i], live: false, http_status: 0, error: r.__error } : r));

  const live = checked.filter(c => c.live);
  const dead = checked.length - live.length;
  const withSocial = live.filter(hasSocial);
  const noSocial = live.length - withSocial.length;

  // Manual entries are never dropped for lacking socials: the customer picked them.
  const kept = live.filter(c => c.source === 'manual' || !requireSocial || hasSocial(c));
  const final = kept.slice(0, want);

  if (dead) notes.push(`${dead} site${dead === 1 ? '' : 's'} did not load and ${dead === 1 ? 'was' : 'were'} skipped.`);
  if (requireSocial && noSocial) notes.push(`${noSocial} live site${noSocial === 1 ? ' had' : 's had'} no Instagram, Facebook or TikTok link and ${noSocial === 1 ? 'was' : 'were'} skipped.`);
  if (final.length < 3) notes.push(`Only ${final.length} usable site${final.length === 1 ? '' : 's'} found — an episode needs 3. Add more by hand below.`);

  return {
    provider,
    provider_error: providerError,
    candidates: final.map(c => ({
      business_name: c.business_name,
      website_url: c.website_url,
      instagram_handle: c.instagram_handle || null,
      facebook_url: c.facebook_url || null,
      tiktok_handle: c.tiktok_handle || null,
      webese_preview_url: c.webese_preview_url || null,
      address: c.address || null,
      rating: c.rating,
      source: c.source,
      has_social: hasSocial(c),
    })),
    stats: {
      listings: raw.length,
      without_website: Math.max(0, listingsWithoutSite),
      checked: checked.length,
      live: live.length,
      with_social: withSocial.length,
      returned: final.length,
    },
    notes,
    query,
  };
}

module.exports = {
  discover, parseManualInput, toCandidate, extractSocials, inspectSite, searchOutscraper, outscraperToRecord,
  isRealWebsiteHost, hasSocial,
};
