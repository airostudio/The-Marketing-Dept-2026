/**
 * api/_lib/tiktok-makeover/audit.js — how bad is this website, in numbers a
 * viewer can see on screen?
 *
 * Two independent reads of the same site, merged:
 *
 *   1. Google PageSpeed Insights, mobile strategy — the performance score and
 *      the lab LCP/FCP, plus the audits that make good roast material
 *      (viewport, font size, tap targets, page weight).
 *   2. The live homepage HTML — rigid-template builders, no structured data
 *      (schema), no meta description, no tap-to-call, no HTTPS, a footer
 *      still saying © 2017.
 *
 * ── The score ─────────────────────────────────────────────────────────────
 * audit_score is 0–100, HIGHER IS HEALTHIER, so "the three worst" is the
 * three lowest.
 *
 *   signal_score = 100 − (18 per high issue + 9 per medium + 4 per low), floor 0
 *   with PageSpeed    →  round(0.6 × mobile performance + 0.4 × signal_score)
 *   without PageSpeed →  signal_score − 10 if the HTML itself took > 3 s to arrive
 *
 * Without PageSpeed, load_time_ms is the time the HTML took to arrive and the
 * result says so (load_time_source), so a number measured one way is never
 * shown as if it were measured the other.
 */

'use strict';

const { fetchPageSpeed } = require('../pagespeed-client.js');
const { safeFetchText } = require('../safe-fetch.js');

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };
const SEVERITY_COST = { high: 18, medium: 9, low: 4 };

/** Site-builder footprints, found in HTML. The label is what the roast says. */
const TEMPLATE_BUILDERS = [
  { re: /static\.parastorage\.com|wixstatic\.com|X-Wix-|wix\.com\/website/i, name: 'Wix' },
  { re: /static1\.squarespace\.com|squarespace-cdn|<!-- This is Squarespace/i, name: 'Squarespace' },
  { re: /img1\.wsimg\.com|godaddy\.com\/websites|websitebuilder\.godaddy/i, name: 'GoDaddy Website Builder' },
  { re: /weebly\.com|editmysite\.com/i, name: 'Weebly' },
  { re: /jimdo(?:free|site)?\.com|jimcdn\.com/i, name: 'Jimdo' },
  { re: /site123\.(?:com|me)|cdn-cms\.f-static\.net/i, name: 'Site123' },
  { re: /cdn\.website-start\.de|strato-editor|ionos\.com\/websites|1and1-editor/i, name: 'IONOS MyWebsite' },
  { re: /<meta[^>]+generator[^>]+(?:Wix|Squarespace|Weebly|Jimdo|GoDaddy|Site123|Webnode|Strikingly)/i, name: 'a website builder' },
];

function first(re, text) {
  const m = re.exec(text);
  return m ? m[1] : null;
}

/**
 * Issues read from the homepage HTML alone.
 *
 * @param {string} html
 * @param {string} finalUrl  the address the page was actually served from (after redirects)
 * @param {{now?: Date}} [opts]
 * @returns {Array<{code:string,label:string,severity:'high'|'medium'|'low',detail:string}>}
 */
function htmlIssues(html, finalUrl, opts = {}) {
  const issues = [];
  const page = String(html || '');
  const year = (opts.now || new Date()).getFullYear();
  const add = (code, label, severity, detail) => issues.push({ code, label, severity, detail });

  if (/^http:\/\//i.test(String(finalUrl || ''))) {
    add('no_https', 'No HTTPS — "Not secure"', 'high', 'The site is served over plain HTTP, so browsers warn visitors it is not secure.');
  }
  if (!/<meta[^>]+name=["']viewport["']/i.test(page)) {
    add('no_viewport', 'Not built for phones', 'high', 'No viewport tag: phones render it as a shrunken desktop page.');
  }
  if (!/application\/ld\+json/i.test(page) && !/itemtype=["']https?:\/\/schema\.org/i.test(page)) {
    add('no_schema', 'No schema markup', 'medium', 'No structured data, so Google cannot show hours, reviews or services in results.');
  }
  if (!/<meta[^>]+name=["']description["'][^>]+content=["'][^"']{20,}/i.test(page) &&
      !/<meta[^>]+content=["'][^"']{20,}["'][^>]+name=["']description["']/i.test(page)) {
    add('no_meta_description', 'No meta description', 'low', 'Google writes its own snippet because the page does not supply one.');
  }
  if (!/href=["']tel:/i.test(page)) {
    add('no_tap_to_call', 'No tap-to-call', 'medium', 'A phone visitor cannot call with one tap: the number is not a tel: link.');
  }
  for (const b of TEMPLATE_BUILDERS) {
    if (b.re.test(page)) {
      add('template_builder', `Rigid ${b.name} template`, 'medium', `Built on ${b.name}\'s fixed layout, which limits speed, design and SEO control.`);
      break;
    }
  }
  const years = [...page.matchAll(/(?:©|&copy;|copyright)[^<\d]{0,30}((?:19|20)\d{2})/gi)].map(m => Number(m[1]));
  const newest = years.length ? Math.max(...years) : 0;
  if (newest && newest <= year - 3) {
    add('stale_copyright', `Footer still says © ${newest}`, 'medium', `The copyright year is ${year - newest} years out of date — it looks abandoned.`);
  }
  if (/<(?:marquee|blink)\b|<font\b|<center\b|\.swf["'\s>]/i.test(page) || (page.match(/<table\b/gi) || []).length >= 8) {
    add('outdated_markup', 'Outdated 2000s markup', 'low', 'Layout built from tables, font tags or Flash-era elements.');
  }
  if (!/<h1[\s>]/i.test(page)) {
    add('no_h1', 'No main heading (H1)', 'low', 'The page has no H1, so search engines cannot tell what it is about.');
  }
  return issues;
}

/**
 * Issues and numbers read from a PageSpeed Insights response.
 *
 * @param {object} data  the raw PSI JSON
 * @returns {{performance:number|null, lcp_ms:number|null, fcp_ms:number|null, issues:Array<object>}|null}
 */
function psiSummary(data) {
  const lh = data && data.lighthouseResult;
  if (!lh || !lh.categories || !lh.categories.performance || lh.categories.performance.score == null) return null;
  const audits = lh.audits || {};
  const num = (id) => (audits[id] && typeof audits[id].numericValue === 'number' ? audits[id].numericValue : null);
  const failed = (id) => audits[id] && typeof audits[id].score === 'number' && audits[id].score < 0.9 && audits[id].scoreDisplayMode !== 'notApplicable' && audits[id].scoreDisplayMode !== 'manual';

  const performance = Math.round(lh.categories.performance.score * 100);
  const lcp = num('largest-contentful-paint');
  const fcp = num('first-contentful-paint');
  const issues = [];
  const add = (code, label, severity, detail) => issues.push({ code, label, severity, detail });

  if (lcp != null) {
    const s = (lcp / 1000).toFixed(1);
    if (lcp > 4000) add('slow_lcp', `Slow: ${s}s to load`, 'high', `Largest Contentful Paint is ${s}s on mobile (Google wants under 2.5s).`);
    else if (lcp > 2500) add('slow_lcp', `Sluggish: ${s}s to load`, 'medium', `Largest Contentful Paint is ${s}s on mobile (Google wants under 2.5s).`);
  }
  if (performance < 50) add('low_performance', `Mobile speed score ${performance}`, 'high', `PageSpeed rates the mobile performance ${performance}/100.`);
  else if (performance < 75) add('low_performance', `Mobile speed score ${performance}`, 'medium', `PageSpeed rates the mobile performance ${performance}/100.`);

  if (failed('viewport')) add('psi_viewport', 'Not mobile-friendly', 'high', 'PageSpeed found no valid viewport for mobile.');
  if (failed('font-size')) add('tiny_text', 'Text too small to read', 'medium', 'Legible font sizes fail on mobile.');
  if (failed('tap-targets')) add('tiny_tap_targets', 'Buttons too small to tap', 'medium', 'Tap targets are too small or too close together.');
  const weight = num('total-byte-weight');
  if (weight != null && weight > 3 * 1024 * 1024) {
    add('heavy_page', `${(weight / 1048576).toFixed(1)} MB page`, 'medium', `The page weighs ${(weight / 1048576).toFixed(1)} MB — heavy for a phone on mobile data.`);
  }
  const cls = num('cumulative-layout-shift');
  if (cls != null && cls > 0.25) add('layout_shift', 'Page jumps while loading', 'medium', `Cumulative layout shift is ${cls.toFixed(2)} (should be under 0.1).`);
  const tbt = num('total-blocking-time');
  if (tbt != null && tbt > 600) add('blocked_main_thread', 'Freezes while loading', 'medium', `${Math.round(tbt)}ms of blocking time — taps do nothing until it clears.`);

  return { performance, lcp_ms: lcp != null ? Math.round(lcp) : null, fcp_ms: fcp != null ? Math.round(fcp) : null, issues };
}

function mergeIssues(...lists) {
  const byCode = new Map();
  for (const list of lists) {
    for (const i of list) {
      const prev = byCode.get(i.code);
      if (!prev || SEVERITY_RANK[i.severity] > SEVERITY_RANK[prev.severity]) byCode.set(i.code, i);
    }
  }
  // not_mobile_friendly said twice (HTML + PSI) is one pill, not two.
  if (byCode.has('no_viewport') && byCode.has('psi_viewport')) byCode.delete('psi_viewport');
  return [...byCode.values()].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

function signalScore(issues) {
  return Math.max(0, 100 - issues.reduce((sum, i) => sum + SEVERITY_COST[i.severity], 0));
}

/**
 * Audit one site.
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {string} [opts.psiKey]
 * @param {object} [deps]  injected for tests: fetchPageSpeed, safeFetchText, now
 * @returns {Promise<{
 *   reachable: boolean, audit_score: number, load_time_ms: number,
 *   load_time_source: 'pagespeed_lcp'|'pagespeed_fcp'|'html_fetch'|null,
 *   mobile_issues: Array<object>, performance: number|null, data_quality: 'pagespeed'|'html_only'|'none',
 *   notes: string[]
 * }>}
 */
async function auditSite(url, opts = {}, deps = {}) {
  const psi = deps.fetchPageSpeed || fetchPageSpeed;
  const get = deps.safeFetchText || safeFetchText;
  const notes = [];

  const startedAt = Date.now();
  const [htmlResult, psiResult] = await Promise.allSettled([
    get(url, {
      timeoutMs: 15000,
      maxBytes: 1.5 * 1024 * 1024,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36', Accept: 'text/html,application/xhtml+xml' },
    }).then(r => ({ ...r, ms: Date.now() - startedAt })),
    psi(url, 'mobile', opts.psiKey, { timeoutMs: 58000 }),
  ]);

  let html = null;
  if (htmlResult.status === 'fulfilled' && htmlResult.value.status >= 200 && htmlResult.value.status < 400) {
    html = htmlResult.value;
  } else if (htmlResult.status === 'fulfilled') {
    notes.push(`The site answered HTTP ${htmlResult.value.status}.`);
  } else {
    notes.push(`The site could not be fetched (${htmlResult.reason && htmlResult.reason.message ? htmlResult.reason.message : 'error'}).`);
  }

  let summary = null;
  if (psiResult.status === 'fulfilled') {
    const { status, data } = psiResult.value;
    summary = status >= 200 && status < 300 ? psiSummary(data) : null;
    if (!summary) {
      const why = (data && data.error && data.error.message) || `HTTP ${status}`;
      notes.push(`PageSpeed Insights gave no result (${String(why).slice(0, 140)}).`);
    }
  } else {
    notes.push(`PageSpeed Insights could not be reached (${psiResult.reason && psiResult.reason.message ? psiResult.reason.message : 'error'}).`);
  }

  if (!html && !summary) {
    return {
      reachable: false, audit_score: 0, load_time_ms: 0, load_time_source: null,
      mobile_issues: [{ code: 'unreachable', label: 'Site would not load', severity: 'high', detail: notes.join(' ') || 'No response.' }],
      performance: null, data_quality: 'none', notes,
    };
  }

  const fromHtml = html ? htmlIssues(html.text, html.url, { now: deps.now }) : [];
  const issues = mergeIssues(summary ? summary.issues : [], fromHtml);
  const signals = signalScore(issues);

  let score;
  let loadMs;
  let source;
  if (summary) {
    score = Math.round(0.6 * summary.performance + 0.4 * signals);
    loadMs = summary.lcp_ms || summary.fcp_ms || (html ? html.ms : 0);
    source = summary.lcp_ms ? 'pagespeed_lcp' : (summary.fcp_ms ? 'pagespeed_fcp' : 'html_fetch');
  } else {
    score = signals - (html && html.ms > 3000 ? 10 : 0);
    loadMs = html ? html.ms : 0;
    source = 'html_fetch';
    if (html && html.ms > 3000) issues.unshift({ code: 'slow_response', label: `Slow: ${(html.ms / 1000).toFixed(1)}s to respond`, severity: 'high', detail: `The page took ${(html.ms / 1000).toFixed(1)}s just to start arriving.` });
  }

  return {
    reachable: true,
    audit_score: Math.max(0, Math.min(100, Math.round(score))),
    load_time_ms: Math.max(0, Math.round(loadMs || 0)),
    load_time_source: source,
    mobile_issues: issues.slice(0, 8),
    performance: summary ? summary.performance : null,
    data_quality: summary ? 'pagespeed' : 'html_only',
    notes,
  };
}

/**
 * The episode: the three lowest-scoring reachable sites, worst first.
 * Ties go to the slower site. Unreachable sites cannot be filmed.
 */
function pickWorst(audited, n = 3) {
  return audited
    .filter(a => a.audit && a.audit.reachable)
    .sort((a, b) => a.audit.audit_score - b.audit.audit_score || b.audit.load_time_ms - a.audit.load_time_ms)
    .slice(0, n);
}

module.exports = { auditSite, htmlIssues, psiSummary, mergeIssues, signalScore, pickWorst, SEVERITY_COST };
