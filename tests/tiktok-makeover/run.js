/**
 * TikTok SiteFlip Studio — backend checks.
 *
 *   node tests/tiktok-makeover/run.js
 *
 * No network, no keys, no database: every dependency a route reaches for
 * (auth, rate limit, Supabase REST, R2, SSRF gate, the social adapters) is
 * replaced through require.cache, and `fetch` is a recorder. What is checked is
 * the behaviour a customer would hit: the exact DM, the fallbacks when a key is
 * missing, who may touch whose episode, and what is sent to TikTok/Instagram/X.
 */
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
const abs = p => path.join(REPO, p);

const failures = [];
const check = (name, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (!cond && extra !== undefined ? '\n        ' + JSON.stringify(extra).slice(0, 300) : ''));
  if (!cond) failures.push(name);
};
const section = t => console.log('\n' + t);

const mock = (rel, exports) => { const f = abs(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };

/* ── Environment: start from nothing so every fallback is the default ── */
const ENV_KEYS = ['OUTSCRAPER_API_KEY', 'GOOGLE_PLACES_API_KEY', 'PAGESPEED_API_KEY', 'GOOGLE_PAGESPEED_API_KEY', 'ANTHROPIC_API_KEY', 'ELEVENLABS_API_KEY',
  'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_PUBLIC_BASE_URL', 'RENDER_WEBHOOK_URL', 'RENDER_WEBHOOK_SECRET',
  'TIKTOK_ACCESS_TOKEN', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REFRESH_TOKEN', 'TIKTOK_PRIVACY_LEVEL',
  'INSTAGRAM_USER_ID', 'INSTAGRAM_ACCESS_TOKEN', 'META_PAGE_ACCESS_TOKEN', 'TWITTER_USER_ACCESS_TOKEN'];
const clearEnv = () => ENV_KEYS.forEach(k => { delete process.env[k]; });
clearEnv();
process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';

const realFetch = global.fetch;
const fetchLog = [];
let fetchPlan = () => ({ ok: true, status: 200, body: {} });
global.fetch = async (url, init) => {
  const entry = { url: String(url), init: init || {}, body: init && init.body ? (() => { try { return JSON.parse(init.body); } catch { return init.body; } })() : null };
  fetchLog.push(entry);
  const r = fetchPlan(entry);
  return { ok: r.ok !== false, status: r.status || 200, json: async () => r.body || {}, text: async () => JSON.stringify(r.body || {}), headers: { get: () => null } };
};

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

(async () => {
  /* ═══ 1. Pure helpers ═══ */
  section('Shared helpers');
  const S = require(abs('api/_lib/tiktok-makeover/shared.js'));

  check('DM template is exactly the specified message',
    S.DM_TEMPLATE === "Hey {business_name}, we featured your business in our {city} {niche} design makeover series today — thought you'd want to see! {post_url}");
  const dm = S.buildDm({ businessName: 'Joe’s Plumbing', city: 'Austin', niche: 'plumbers' });
  check('buildDm fills name/city/niche and leaves {post_url} for later',
    dm === "Hey Joe’s Plumbing, we featured your business in our Austin plumbers design makeover series today — thought you'd want to see! {post_url}", dm);
  check('fillDm swaps in the live link', S.fillDm(dm, 'https://tiktok.com/@a/video/1').endsWith('see! https://tiktok.com/@a/video/1'));
  check('fillDm with no link keeps the placeholder', S.fillDm(dm, '').endsWith('{post_url}'));
  check('buildDm is not fooled by $& in a business name', S.buildDm({ businessName: "Joe's $& Sons", city: 'A', niche: 'b' }).startsWith("Hey Joe's $& Sons,"));
  check('fillDm replaces every occurrence', S.fillDm('{post_url} {post_url}', 'X') === 'X X');

  check('normaliseUrl adds https and strips junk', S.normaliseUrl('joesplumbing.com/about?x=1') === 'https://joesplumbing.com/about?x=1');
  check('normaliseUrl rejects javascript:/data:/ftp:', !S.normaliseUrl('javascript:alert(1)') && !S.normaliseUrl('data:text/html,x') && !S.normaliseUrl('ftp://a.com'));
  check('normaliseHandle accepts @name and profile URLs',
    S.normaliseHandle('@joes_plumbing') === 'joes_plumbing' && S.normaliseHandle('https://instagram.com/joes.plumbing/') === 'joes.plumbing');
  check('normaliseHandle rejects nonsense', !S.normaliseHandle('not a handle!!') && !S.normaliseHandle('<script>'));
  check('nameFromHost makes a readable name', S.nameFromHost('joes-plumbing.com') === 'Joes Plumbing');
  check('listWords joins naturally', S.listWords(['A', 'B', 'C']) === 'A, B and C' && S.listWords(['A']) === 'A');
  check('cleanText strips control characters and caps length', S.cleanText('a\u0000b\n\nc', 3) === 'a b');
  const order = [];
  const mapped = await S.mapLimit([30, 5, 15], 2, async (ms, i) => { await new Promise(r => setTimeout(r, ms)); order.push(i); return i * 2; });
  check('mapLimit keeps result order', mapped.join() === '0,2,4' && order.join() !== '0,1,2');
  const errMap = await S.mapLimit([1, 2], 2, async n => { if (n === 2) throw new Error('boom'); return n; });
  check('mapLimit captures a failure instead of rejecting', errMap[0] === 1 && errMap[1].__error === 'boom');

  section('Capability report never leaks values');
  process.env.ELEVENLABS_API_KEY = 'sk-secret-eleven';
  process.env.TIKTOK_ACCESS_TOKEN = 'tt-secret';
  let caps = S.capabilityReport();
  check('nothing configured → storage blocking, others on fallback',
    caps.storage.ready === false && caps.storage.missing.length === 5 && caps.script.ready === false && caps.discovery.provider === 'manual');
  check('configured keys read as ready', caps.voiceover.ready === true && caps.tiktok.ready === true);
  check('report contains variable names but no secret values', !JSON.stringify(caps).includes('sk-secret-eleven') && !JSON.stringify(caps).includes('tt-secret'));
  clearEnv();
  process.env.GOOGLE_PAGESPEED_API_KEY = 'k';
  check('the repo’s older PageSpeed variable name is accepted', S.capabilityReport().audit.ready === true);
  clearEnv();

  /* ═══ 2. Discovery parsing ═══ */
  section('Discovery');
  const D = require(abs('api/_lib/tiktok-makeover/discover.js'));
  check('one URL per line', D.parseManualInput('https://a.com\nb.com').length === 2);
  const withHeader = D.parseManualInput('website,name,instagram\nhttps://a.com,Alpha,@alpha');
  check('CSV with a header maps columns by name', withHeader[0].business_name === 'Alpha' && withHeader[0].instagram_handle === '@alpha', withHeader);
  const headerless = D.parseManualInput('"Joe, Jr. Plumbing", joes.com, joesplumbing, , , https://webese.ai/p/1');
  check('headerless row: quoted name, url, handle and preview', headerless[0].business_name === 'Joe, Jr. Plumbing' && headerless[0].website_url === 'joes.com' &&
    headerless[0].instagram_handle === 'joesplumbing' && headerless[0].webese_preview_url === 'https://webese.ai/p/1', headerless);
  check('rows with no URL are skipped', D.parseManualInput('just words\n').length === 0);
  check('toCandidate normalises and rejects junk hosts',
    D.toCandidate({ website_url: 'Joes.com', instagram: '@joes' }, 'manual').website_url === 'https://joes.com/' || D.toCandidate({ website_url: 'Joes.com' }, 'manual').website_url.startsWith('https://joes.com'));
  check('facebook.com / linktr.ee are not a business website', D.toCandidate({ website_url: 'https://facebook.com/joes' }, 'x') === null && D.toCandidate({ website_url: 'https://linktr.ee/joes' }, 'x') === null);
  check('localhost is not a business website', D.toCandidate({ website_url: 'http://localhost:3000' }, 'x') === null);
  const socials = D.extractSocials(`<a href="https://www.instagram.com/joes_plumbing/">ig</a><a href="https://facebook.com/joesplumbing">fb</a><a href="https://www.tiktok.com/@joestok">t</a>
    <a href="https://www.instagram.com/p/ABC123/">a post, not a profile</a><a href="https://www.instagram.com/accounts/login">login</a>`);
  check('extractSocials finds IG, Facebook and TikTok profiles', socials.instagram_handle === 'joes_plumbing' && /facebook\.com\/joesplumbing/.test(socials.facebook_url || '') && socials.tiktok_handle === 'joestok', socials);
  check('extractSocials ignores post and login links', D.extractSocials('<a href="https://www.instagram.com/p/ABC123/">x</a><a href="https://www.instagram.com/accounts/login">y</a>').instagram_handle == null);

  const livePage = '<html><a href="https://www.instagram.com/alpha_co/">ig</a></html>';
  const found = await D.discover({ city: 'Austin', niche: 'plumbers', count: 9, manual: [{ website_url: 'https://a.example.com' }, { website_url: 'https://dead.example.com' }], requireSocial: true },
    { safeFetchText: async (u) => (/dead/.test(u) ? { status: 503, text: '', url: u } : { status: 200, text: livePage, url: u }) });
  check('with no directory key discover uses the manual list only, drops dead sites, and says so',
    found.provider === 'manual' && found.candidates.length === 1 && found.candidates[0].instagram_handle === 'alpha_co' && /OUTSCRAPER_API_KEY/.test(found.notes.join(' ')), found);

  /* ═══ 3. Audit scoring ═══ */
  section('Audit');
  const A = require(abs('api/_lib/tiktok-makeover/audit.js'));
  const bad = '<html><head><title>x</title></head><body><table width="100"><font>old</font></table><p>© 2009 Joe</p><script src="https://static.wixstatic.com/x.js"></script></body></html>';
  const issues = A.htmlIssues(bad, 'http://joes.com');
  const labels = issues.map(i => i.label).join('|');
  check('flags the visible problems on an old site (no https, not built for phones, no tap-to-call…)', /not secure/i.test(labels) && /phones/i.test(labels) && issues.length >= 5, labels);
  check('every issue has a severity, label and detail', issues.every(i => i.label && i.detail && ['high', 'medium', 'low'].includes(i.severity)));
  const good = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><meta name="description" content="d"><script type="application/ld+json">{}</script></head><body><h1>Hi</h1><a href="tel:5125550100">Call</a><p>© ' + new Date().getFullYear() + '</p></body></html>';
  const goodIssues = A.htmlIssues(good, 'https://joes.com');
  check('a modern page has far fewer issues', goodIssues.length < issues.length && goodIssues.length <= 1, { good: goodIssues.map(i => i.label), bad: issues.length });
  check('signalScore is lower for the worse site', A.signalScore(issues) < A.signalScore(goodIssues));
  const psi = { lighthouseResult: { categories: { performance: { score: 0.31 } }, audits: { 'largest-contentful-paint': { numericValue: 7400 }, 'first-contentful-paint': { numericValue: 3100 }, viewport: { score: 0 } } } };
  let audited = await A.auditSite('https://slow.example.com', {}, { fetchPageSpeed: async () => ({ status: 200, data: psi }), safeFetchText: async () => ({ status: 200, text: bad, url: 'http://slow.example.com', ms: 900 }) });
  check('audit with PageSpeed: reachable, scored, load time from LCP, data_quality pagespeed', audited.reachable && audited.data_quality === 'pagespeed' && audited.load_time_ms === 7400 && audited.audit_score > 0 && audited.audit_score < 50, audited);
  audited = await A.auditSite('https://slow.example.com', {}, { fetchPageSpeed: async () => { throw new Error('no key / quota'); }, safeFetchText: async () => ({ status: 200, text: bad, url: 'http://slow.example.com', ms: 4200 }) });
  check('audit without PageSpeed falls back to HTML signals and says so', audited.reachable && audited.data_quality === 'html_only' && /PageSpeed/.test(audited.notes.join(' ')) && audited.audit_score > 0, audited);
  audited = await A.auditSite('https://gone.example.com', {}, { fetchPageSpeed: async () => { throw new Error('x'); }, safeFetchText: async () => { throw new Error('ENOTFOUND'); } });
  check('an unreachable site is reported unreachable (score 0, never fabricated)', audited.reachable === false && audited.audit_score === 0 && audited.data_quality === 'none');
  const mk = (name, score, ms, reachable = true) => ({ business_name: name, audit: { audit_score: score, load_time_ms: ms, reachable } });
  const picked = A.pickWorst([mk('Mid', 50, 1000), mk('Worst', 10, 1000), mk('Gone', 0, 0, false), mk('Best', 90, 1000), mk('Low', 30, 1000)], 3);
  check('pickWorst returns the 3 lowest reachable, worst first', picked.map(p => p.business_name).join() === 'Worst,Low,Mid', picked.map(p => p.business_name));
  check('pickWorst breaks ties on the slower site', A.pickWorst([mk('Fast', 20, 1000), mk('Slow', 20, 9000)], 2)[0].business_name === 'Slow');

  /* ═══ 4. Script ═══ */
  section('Script');
  const SC = require(abs('api/_lib/tiktok-makeover/script.js'));
  check('clampWords cuts to the budget', SC.clampWords('one two three four five', 3).split(/\s+/).length <= 3);
  const targets3 = [1, 2, 3].map(rank => ({ id: 't' + rank, rank, business_name: 'Biz ' + rank, website_url: `https://biz${rank}.com`, audit_score: 20 + rank, load_time_ms: 5000 + rank * 100,
    mobile_issues: [{ label: 'Slow to load', severity: 'high' }], instagram_handle: 'biz' + rank, tiktok_handle: null, facebook_url: null }));
  const ctx = { city: 'Austin', niche: 'plumbers', targets: targets3 };
  const { script: norm } = SC.normaliseScript(SC.templateScript(ctx), ctx, 'template');
  check('script has exactly the five beats in order', norm.beats.map(b => b.id).join() === 'hook,site1,site2,site3,cta', norm.beats.map(b => b.id));
  check('every beat obeys its word budget', norm.beats.every((b, i) => b.voiceover.split(/\s+/).length <= S.BEATS[i].maxWords), norm.beats.map(b => b.voiceover.split(/\s+/).length));
  check('hook names the niche and the city', /plumbers/i.test(norm.beats[0].voiceover + norm.beats[0].on_screen) && /austin/i.test(norm.beats[0].voiceover + norm.beats[0].on_screen));
  check('CTA tells people to comment', /comment/i.test(norm.beats[4].voiceover));
  check('each site beat names its business', [1, 2, 3].every(n => new RegExp('Biz ' + n, 'i').test(norm.beats[n].voiceover + norm.beats[n].on_screen)));
  check('hashtags include the location', norm.hashtags.some(h => /austin/i.test(h)), norm.hashtags);
  check('tags list the featured businesses’ handles', norm.tags && norm.tags.instagram.length === 3, norm.tags);
  const wild = SC.normaliseScript({ beats: [{ id: 'hook', voiceover: 'x '.repeat(80), callouts: ['a'.repeat(100), 'b', 'c', 'd'] }, { id: 'site1', voiceover: 'y '.repeat(200), callouts: ['q'.repeat(90), '2', '3', '4', '5'] }], caption: 'c'.repeat(900) }, ctx).script;
  check('over-long model output is clamped, missing beats are filled', wild.beats.length === 5 && wild.beats[0].voiceover.split(/\s+/).length <= 12 && wild.beats[1].voiceover.split(/\s+/).length <= 42 && wild.beats[3].voiceover.length > 0);
  check('callouts are capped at 3 and 28 characters', wild.beats[1].callouts.length <= 3 && wild.beats[1].callouts.every(c => c.length <= 28), wild.beats[1].callouts);
  check('caption is capped', wild.caption.length <= 150, wild.caption.length);
  const hashes = SC.cleanHashtags(['#WebDesign', 'web design!', '<script>'], 'Austin', 'plumbers');
  check('cleanHashtags strips # and junk and always adds location tags', hashes.includes('webdesign') && hashes.includes('austin') && hashes.every(h => /^[a-z0-9_]+$/i.test(h)), hashes);
  const written = await SC.writeScript(ctx);
  check('no ANTHROPIC_API_KEY → template script, labelled, with the missing variable', written.source === 'template' && written.missing_env.includes('ANTHROPIC_API_KEY') && written.script.beats.length === 5, written.source);
  process.env.ANTHROPIC_API_KEY = 'k';
  const viaClaude = await SC.writeScript(ctx, { callClaude: async () => ({ success: true, data: { beats: [{ id: 'hook', voiceover: 'Austin plumbers have a problem.' }], caption: 'c' } }) });
  check('with a key, the model draft is forced onto the timeline', viaClaude.source === 'claude' && viaClaude.script.beats.length === 5, viaClaude.source);
  const brokenClaude = await SC.writeScript(ctx, { callClaude: async () => { throw new Error('overloaded'); } });
  check('a Claude failure falls back to the template and reports why', brokenClaude.source === 'template' && /overloaded/.test(brokenClaude.claude_error || ''), brokenClaude);
  delete process.env.ANTHROPIC_API_KEY;

  /* ═══ 5. Voice hashing ═══ */
  section('Voice');
  const V = require(abs('api/_lib/tiktok-makeover/voice.js'));
  check('audioHash is stable and sensitive to text, voice and model',
    V.audioHash('hi', 'v', 'm') === V.audioHash('hi', 'v', 'm') && V.audioHash('hi', 'v', 'm') !== V.audioHash('hi!', 'v', 'm') && V.audioHash('hi', 'v', 'm') !== V.audioHash('hi', 'v2', 'm') && V.audioHash('hi', 'v', 'm') !== V.audioHash('hi', 'v', 'm2'));
  check('voice defaults', V.voiceSettings().voiceId === V.DEFAULT_VOICE_ID);

  /* ═══ 6. Social adapters with video ═══ */
  section('publishPost with a video');
  const P = require(abs('api/publish-social-post.js'));
  const VIDEO = 'https://cdn.example.com/ep.mp4';
  let r = await P.publishPost({ platform: 'TikTok', body: 'cap', videoUrl: VIDEO });
  check('TikTok unconfigured → not_connected naming the variable', r.status === 'not_connected' && /TIKTOK_ACCESS_TOKEN/.test(r.error), r);
  process.env.TIKTOK_ACCESS_TOKEN = 'tok';
  fetchLog.length = 0; fetchPlan = () => ({ body: { data: { publish_id: 'p1' }, error: { code: 'ok' } } });
  r = await P.publishPost({ platform: 'TikTok', headline: 'h', body: 'caption', hashtags: ['a'], videoUrl: VIDEO });
  const tt = fetchLog[0];
  check('TikTok video goes to the video init endpoint with PULL_FROM_URL', /post\/publish\/video\/init/.test(tt.url) && tt.body.source_info.source === 'PULL_FROM_URL' && tt.body.source_info.video_url === VIDEO, tt);
  check('TikTok privacy defaults to PUBLIC_TO_EVERYONE', tt.body.post_info.privacy_level === 'PUBLIC_TO_EVERYONE');
  check('TikTok returns publishing + publish id, not a fabricated URL', r.success && r.status === 'publishing' && r.platformPostId === 'p1' && !r.url, r);
  process.env.TIKTOK_PRIVACY_LEVEL = 'SELF_ONLY';
  fetchLog.length = 0; await P.publishPost({ platform: 'TikTok', body: 'c', videoUrl: VIDEO });
  check('TIKTOK_PRIVACY_LEVEL is honoured', fetchLog[0].body.post_info.privacy_level === 'SELF_ONLY');
  fetchPlan = () => ({ ok: false, status: 403, body: { error: { code: 'unaudited_client_can_only_post_to_private_accounts', message: 'private only' } } });
  r = await P.publishPost({ platform: 'TikTok', body: 'c', videoUrl: VIDEO });
  check('a TikTok rejection surfaces its message', r.success === false && /private only/.test(r.error), r);
  delete process.env.TIKTOK_ACCESS_TOKEN;
  process.env.TIKTOK_CLIENT_KEY = 'ck'; process.env.TIKTOK_CLIENT_SECRET = 'cs'; process.env.TIKTOK_REFRESH_TOKEN = 'rt';
  fetchLog.length = 0; fetchPlan = e => /oauth\/token/.test(e.url) ? { body: { access_token: 'fresh' } } : { body: { data: { publish_id: 'p2' } } };
  r = await P.publishPost({ platform: 'TikTok', body: 'c', videoUrl: VIDEO });
  check('refresh-token credentials are exchanged, then used', /oauth\/token/.test(fetchLog[0].url) && fetchLog[1].init.headers.Authorization === 'Bearer fresh' && r.success, fetchLog.map(f => f.url));
  clearEnv();

  r = await P.publishPost({ platform: 'Instagram', body: 'c', videoUrl: VIDEO });
  check('Instagram unconfigured → not_connected', r.status === 'not_connected', r);
  process.env.INSTAGRAM_USER_ID = '17841'; process.env.INSTAGRAM_ACCESS_TOKEN = 'igtok';
  P.IG_POLL.intervalMs = 1; P.IG_POLL.maxMs = 200;
  let polls = 0;
  fetchLog.length = 0; fetchPlan = e => {
    if (/\/media$/.test(e.url)) return { body: { id: 'c1' } };
    if (/status_code/.test(e.url)) return { body: { status_code: ++polls < 3 ? 'IN_PROGRESS' : 'FINISHED' } };
    if (/media_publish/.test(e.url)) return { body: { id: 'm1' } };
    return { body: {} };
  };
  r = await P.publishPost({ platform: 'Instagram', body: 'reel caption', videoUrl: VIDEO });
  check('Instagram Reel: container → polls until FINISHED → publishes', r.success && polls === 3 && fetchLog[0].body.media_type === 'REELS' && fetchLog[0].body.video_url === VIDEO && fetchLog.some(f => /media_publish/.test(f.url)), { polls, r });
  fetchLog.length = 0; fetchPlan = e => (/\/media$/.test(e.url) ? { body: { id: 'c1' } } : { body: { status_code: 'ERROR' } });
  r = await P.publishPost({ platform: 'Instagram', body: 'c', videoUrl: VIDEO });
  check('Instagram processing ERROR is reported and nothing is published', r.success === false && !fetchLog.some(f => /media_publish/.test(f.url)) && /could not process/.test(r.error), r);
  P.IG_POLL.maxMs = 30; fetchPlan = e => (/\/media$/.test(e.url) ? { body: { id: 'c1' } } : { body: { status_code: 'IN_PROGRESS' } });
  r = await P.publishPost({ platform: 'Instagram', body: 'c', videoUrl: VIDEO });
  check('Instagram that never finishes times out honestly', r.success === false && /still processing/.test(r.error), r);
  clearEnv();

  process.env.TWITTER_USER_ACCESS_TOKEN = 'x';
  fetchLog.length = 0; fetchPlan = () => ({ body: { data: { id: '99' } } });
  r = await P.publishPost({ platform: 'Twitter/X', body: 'z'.repeat(400), videoUrl: VIDEO });
  const tweet = fetchLog[0].body.text;
  check('X post keeps the video link and fits 280 (link counts 23)', tweet.endsWith(VIDEO) && tweet.replace(VIDEO, 'x'.repeat(23)).length <= 280, tweet.length);
  check('X returns a status URL', r.success && /status\/99/.test(r.url), r);
  clearEnv();

  /* ═══ 7. Routes with every dependency replaced ═══ */
  section('Routes');
  // Auth + limits
  let authUser = { userId: UUID, profile: {}, email: 'u@example.com' };
  mock('api/_lib/require-user.js', { requireUser: async (_req, res) => { if (!authUser) { res.status(401).json({ error: 'Sign in' }); return null; } return authUser; } });
  mock('api/_lib/rate-limit.js', { rateLimited: () => false });
  mock('api/_lib/report-failure.js', { withFailureReporting: (_s, h) => h, reportFailure: async () => {} });
  let ssrfBlock = null;
  const realSafe = require(abs('api/_lib/safe-fetch.js'));
  const pages = { default: '<html><head></head><body>old site</body></html>' };
  mock('api/_lib/pagespeed-client.js', { fetchPageSpeed: async () => ({ status: 500, data: {} }) });
  mock('api/_lib/safe-fetch.js', { ...realSafe, safeFetchText: async (u) => (/dead/.test(u) ? { status: 503, text: '', url: u, ms: 10 } : { status: 200, text: pages.default + (/biz4|d\.example/.test(u) ? '<meta name="viewport" content="width=device-width"><a href="tel:1">c</a>' : ''), url: u, ms: /a\.example/.test(u) ? 4500 : 800 }), validateTarget: async (u) => (ssrfBlock && String(u).includes(ssrfBlock) ? { ok: false, reason: 'points at a private address' } : { ok: true }) });
  let storageOn = false;
  const uploads = [];
  mock('api/_lib/r2.js', { isR2Configured: () => storageOn, uploadToR2: async (key) => { uploads.push(key); return `https://cdn.example.com/${key}`; } });

  // Fake Supabase REST: just enough PostgREST to serve the routes.
  const rows = { campaigns: [], targets: [] };
  const sbCalls = [];
  let sbFail = null;
  const eqOf = (p, col) => { const m = new RegExp('[?&]' + col + '=eq\\.([^&]+)').exec(p); return m ? decodeURIComponent(m[1]) : null; };
  const realSb = require(abs('api/_lib/supabase-rest.js'));
  mock('api/_lib/supabase-rest.js', {
    ...realSb,
    sbRest: async (_u, _k, method, p, body) => {
      sbCalls.push([method, p, body]);
      if (sbFail) return sbFail;
      const isC = p.startsWith('/tiktok_makeover_campaigns');
      const t = isC ? rows.campaigns : rows.targets;
      if (method === 'GET') {
        let out = t.filter(x => (!eqOf(p, 'id') || x.id === eqOf(p, 'id')) && (!eqOf(p, 'user_id') || x.user_id === eqOf(p, 'user_id')) && (!eqOf(p, 'campaign_id') || x.campaign_id === eqOf(p, 'campaign_id')));
        if (/order=rank/.test(p)) out = out.slice().sort((a, b) => a.rank - b.rank);
        return { ok: true, status: 200, data: JSON.parse(JSON.stringify(out)) };
      }
      if (method === 'PATCH') {
        const hit = t.filter(x => x.id === eqOf(p, 'id'));
        hit.forEach(x => Object.assign(x, body));
        return { ok: true, status: 200, data: JSON.parse(JSON.stringify(hit)) };
      }
      if (method === 'POST') {
        const arr = (Array.isArray(body) ? body : [body]).map((b, i) => ({ id: b.id || `row-${t.length + i}`, ...b }));
        arr.forEach(a => t.push(a));
        return { ok: true, status: 201, data: JSON.parse(JSON.stringify(arr)) };
      }
      if (method === 'DELETE') { const cid = eqOf(p, 'campaign_id'); for (let i = t.length - 1; i >= 0; i--) if (t[i].campaign_id === cid) t.splice(i, 1); return { ok: true, status: 204, data: [] }; }
      return { ok: false, status: 400, data: {} };
    },
  });
  // The social adapters are exercised above; here only the route's decisions matter.
  const published = [];
  let publishPlan = () => ({ success: true, status: 'publishing', platformPostId: 'pid' });
  mock('api/publish-social-post.js', { publishPost: async (a) => { published.push(a); return publishPlan(a); } });

  for (const f of Object.keys(require.cache)) if (/api\/(tiktok-makeover|_lib\/tiktok-makeover)\//.test(f)) delete require.cache[f];
  const discoverRoute = require(abs('api/tiktok-makeover/discover.js'));
  const auditRoute = require(abs('api/tiktok-makeover/audit.js'));
  const renderRoute = require(abs('api/tiktok-makeover/render.js'));
  const publishRoute = require(abs('api/tiktok-makeover/publish.js'));
  const statusRoute = require(abs('api/tiktok-makeover/status.js'));

  const call = async (handler, { method = 'POST', body = {} } = {}) => {
    const res = { code: 200, payload: undefined, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(p) { this.payload = p; return this; }, end() { return this; } };
    await handler({ method, body, headers: { authorization: 'Bearer t' }, query: {} }, res);
    return res;
  };
  const beatsFull = ['hook', 'site1', 'site2', 'site3', 'cta'].map(id => ({ id, voiceover: `line for ${id}`, on_screen: id }));
  const seed = (over = {}) => {
    rows.campaigns.length = 0; rows.targets.length = 0;
    rows.campaigns.push({ id: UUID, user_id: UUID, title: 'Austin plumbers', city: 'Austin', niche: 'plumbers', status: 'ready_to_render', script_json: { beats: beatsFull, caption: 'cap', hashtags: ['austin'], tags: { tiktok: ['@t'], instagram: ['@i'] } }, video_url: null, tiktok_post_url: null, ...over });
    [1, 2, 3].forEach(rank => rows.targets.push({ id: `tt-${rank}`, campaign_id: UUID, rank, business_name: 'Biz ' + rank, website_url: `https://biz${rank}.com`, webese_preview_url: `https://webese.ai/p/${rank}` }));
  };

  // — guard behaviour common to every route —
  let res = await call(statusRoute, { method: 'POST' });
  check('wrong method → 405', res.code === 405);
  authUser = null; res = await call(statusRoute, { method: 'GET' });
  check('signed-out caller → 401 and nothing runs', res.code === 401);
  authUser = { userId: UUID, profile: {}, email: 'u@example.com' };
  res = await call(statusRoute, { method: 'GET' });
  check('status returns the capability report', res.code === 200 && res.payload.capabilities && res.payload.capabilities.storage.ready === false, res.payload);
  check('every response is no-store', res.headers['Cache-Control'] === 'no-store');

  // — discover —
  res = await call(discoverRoute, { body: { niche: 'plumbers' } });
  check('discover: city is required', res.code === 400 && res.payload.field === 'city');
  res = await call(discoverRoute, { body: { city: 'Austin' } });
  check('discover: niche is required', res.code === 400 && res.payload.field === 'niche');
  rows.campaigns.length = 0;
  res = await call(discoverRoute, { body: { city: 'Austin', niche: 'plumbers', manual: 'https://a.example.com\nhttps://b.example.com', manual_rows: [{ website_url: 'https://c.example.com', instagram_handle: 'c' }], require_social: false } });
  check('discover with no directory key still works from manual input and names the missing variable',
    res.code === 200 && res.payload.provider === 'manual' && res.payload.candidates.length === 3 && /OUTSCRAPER_API_KEY/.test(JSON.stringify(res.payload.missing_env)), res.payload);
  check('manual_rows are merged with pasted text', res.payload.candidates.some(c => /c\.example\.com/.test(c.website_url)));
  check('discover opens a draft episode', rows.campaigns.length === 1 && rows.campaigns[0].status === 'draft' && rows.campaigns[0].user_id === UUID, rows.campaigns[0]);
  check('fewer than 3 candidates is flagged', (await call(discoverRoute, { body: { city: 'Austin', niche: 'plumbers', manual: 'https://a.example.com', require_social: false } })).payload.needs_manual === true);
  sbFail = { ok: false, status: 404, data: { code: '42P01', message: 'relation "tiktok_makeover_campaigns" does not exist' } };
  res = await call(discoverRoute, { body: { city: 'Austin', niche: 'plumbers', manual: 'https://a.example.com' } });
  check('missing migration → 503 migration_missing with the file to run', res.code === 503 && res.payload.code === 'migration_missing' && /supabase-tiktok-makeover\.sql/.test(res.payload.error), res.payload);
  sbFail = null;

  // — audit —
  seed({ status: 'draft', script_json: null });
  res = await call(auditRoute, { body: { campaign_id: 'nope', targets: [] } });
  check('audit: bad campaign id → 400', res.code === 400);
  res = await call(auditRoute, { body: { campaign_id: UUID2, targets: [] } });
  check('audit: someone else’s / unknown episode → 404', res.code === 404 && res.payload.code === 'campaign_not_found');
  res = await call(auditRoute, { body: { campaign_id: UUID, targets: [{ website_url: 'https://a.example.com' }, { website_url: 'https://b.example.com' }] } });
  check('audit: fewer than 3 sites → 422', res.code === 422 && res.payload.code === 'not_enough_sites', res.payload);
  ssrfBlock = '10.0.0.1';
  res = await call(auditRoute, { body: { campaign_id: UUID, targets: [{ website_url: 'http://10.0.0.1/admin' }, { website_url: 'https://b.example.com' }, { website_url: 'https://c.example.com' }] } });
  check('audit: a private address is refused by the SSRF gate and the reason is shown', res.code === 422 && /private address/.test(JSON.stringify(res.payload.notes)), res.payload);
  ssrfBlock = null;

  seed({ status: 'draft', script_json: null }); rows.targets.length = 0;
  res = await call(auditRoute, { body: { campaign_id: UUID, targets: [
    { business_name: 'Alpha Co', website_url: 'https://a.example.com', instagram_handle: 'alpha' }, { business_name: 'Bravo Co', website_url: 'https://b.example.com', facebook_url: 'https://facebook.com/bravo' },
    { business_name: 'Charlie Co', website_url: 'https://c.example.com', instagram_handle: 'charlie' }, { business_name: 'Delta Co', website_url: 'https://d.example.com' },
    { business_name: 'Dead Co', website_url: 'https://dead.example.com' }] } });
  check('audit: audits the pool and keeps the 3 worst reachable sites', res.code === 200 && rows.targets.length === 3 && !rows.targets.some(t => /Dead/.test(t.business_name)), { code: res.code, p: res.payload && res.payload.error, t: rows.targets.map(t => t.business_name) });
  check('audit: ranks 1..3 worst-first and stores load time + issues', rows.targets.map(t => t.rank).join() === '1,2,3' && rows.targets[0].audit_score <= rows.targets[1].audit_score && Array.isArray(rows.targets[0].mobile_issues) && rows.targets[0].mobile_issues.length > 0);
  check('audit: the best-looking site (Delta) is left out', !rows.targets.some(t => /Delta/.test(t.business_name)), rows.targets.map(t => t.business_name));
  check('audit: each target gets the zero-pitch DM with {post_url} still to fill', rows.targets.every(t => /^Hey .+, we featured your business in our Austin plumbers design makeover series today/.test(t.dm_message) && t.dm_message.endsWith('{post_url}')), rows.targets[0].dm_message);
  check('audit: episode moves to auditing', rows.campaigns[0].status === 'auditing');

  // — generate-script —
  const scriptRoute = require(abs('api/tiktok-makeover/generate-script.js'));
  seed({ status: 'draft', script_json: null });
  res = await call(scriptRoute, { body: { campaign_id: UUID } });
  check('generate-script: a draft episode must be audited first → 409', res.code === 409 && res.payload.code === 'campaign_not_scriptable');
  seed({ status: 'auditing', script_json: null }); rows.targets.forEach(t => Object.assign(t, { audit_score: 20, load_time_ms: 6000, mobile_issues: [{ label: 'Not built for phones', severity: 'high' }], dm_status: 'sent' }));
  res = await call(scriptRoute, { body: { campaign_id: UUID } });
  check('generate-script without ANTHROPIC_API_KEY returns a template script and names the variable', res.code === 200 && res.payload.source === 'template' && res.payload.missing_env.includes('ANTHROPIC_API_KEY') && res.payload.script.beats.length === 5, res.payload);
  check('generate-script saves it and readies the render', rows.campaigns[0].status === 'ready_to_render' && rows.campaigns[0].script_json.beats.length === 5 && rows.campaigns[0].video_url === null);
  check('generate-script rewrites each DM but keeps its sent status', rows.targets.every(t => t.dm_status === 'sent' && /series today/.test(t.dm_message) && t.dm_message.endsWith('{post_url}')));
  seed({ status: 'auditing', script_json: null }); rows.targets.pop();
  res = await call(scriptRoute, { body: { campaign_id: UUID } });
  check('generate-script: needs all 3 sites → 422', res.code === 422 && res.payload.code === 'targets_incomplete');

  // — render —
  seed();
  authUser = { userId: UUID2, profile: {}, email: 'o@example.com' };
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: another user cannot render my episode (404)', res.code === 404);
  authUser = { userId: UUID, profile: {}, email: 'u@example.com' };
  seed({ status: 'draft', script_json: null });
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: a draft is not renderable → 409', res.code === 409 && res.payload.code === 'campaign_not_renderable');
  seed({ script_json: { beats: beatsFull.slice(0, 3) } });
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: missing beats → 422 script_incomplete', res.code === 422 && res.payload.code === 'script_incomplete');
  seed(); rows.targets[1].webese_preview_url = null;
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: names the site missing a Webese.ai preview', res.code === 422 && res.payload.code === 'webese_preview_missing' && /Biz 2/.test(res.payload.error), res.payload);
  seed(); ssrfBlock = 'webese.ai/p/3';
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: a preview link at a private address is refused', res.code === 422 && res.payload.code === 'webese_preview_invalid' && /Biz 3/.test(res.payload.error), res.payload);
  ssrfBlock = null; seed();
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render: no storage → 503 missing_env naming every R2 variable', res.code === 503 && res.payload.code === 'missing_env' && res.payload.missing_env.length === 5, res.payload);
  check('render: nothing was queued when storage is missing', rows.campaigns[0].status === 'ready_to_render');

  storageOn = true; Object.assign(process.env, { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET_NAME: 'd', R2_PUBLIC_BASE_URL: 'https://cdn.example.com' });
  seed(); fetchLog.length = 0;
  res = await call(renderRoute, { body: { campaign_id: UUID } });
  check('render without ELEVENLABS_API_KEY: queues, captions-only, names the variable (no crash)',
    res.code === 200 && res.payload.missing_env.includes('ELEVENLABS_API_KEY') && rows.campaigns[0].status === 'rendering' && rows.campaigns[0].script_json.render.state === 'queued' && rows.campaigns[0].script_json.render.voiceover === 'none', res.payload);
  check('render queue mode is reported and nothing external was called', rows.campaigns[0].script_json.render.mode === 'queue' && fetchLog.length === 0, fetchLog.map(f => f.url));
  check('queued render clears the old video', rows.campaigns[0].video_url === null);

  process.env.ELEVENLABS_API_KEY = 'el'; process.env.RENDER_WEBHOOK_URL = 'https://worker.example.com/render'; process.env.RENDER_WEBHOOK_SECRET = 'whsec';
  seed(); fetchLog.length = 0; uploads.length = 0;
  fetchPlan = e => (/elevenlabs/.test(e.url) ? { body: {} } : { body: {} });
  // ElevenLabs returns audio bytes; the route reads an ArrayBuffer through voice.synthesize, so stub that module.
  mock('api/_lib/tiktok-makeover/voice.js', { ...V, synthesize: async (text) => Buffer.from('mp3:' + text) });
  delete require.cache[abs('api/tiktok-makeover/render.js')];
  const renderRoute2 = require(abs('api/tiktok-makeover/render.js'));
  res = await call(renderRoute2, { body: { campaign_id: UUID } });
  check('render with a key: one voice clip per beat uploaded to R2', res.code === 200 && uploads.length === 5 && uploads.every(k => k.startsWith(`tiktok-makeover/${UUID}/${UUID}/vo-`)), uploads);
  check('render stores each clip url + hash on its beat', rows.campaigns[0].script_json.beats.every(b => /^https:\/\/cdn\.example\.com\//.test(b.audio_url) && b.audio_hash));
  check('render pings the worker webhook with the bearer secret', fetchLog.length === 1 && fetchLog[0].init.headers.Authorization === 'Bearer whsec' && fetchLog[0].body.campaign_id === UUID, fetchLog);
  check('render reports webhook mode', rows.campaigns[0].script_json.render.mode === 'webhook');
  uploads.length = 0; rows.campaigns[0].status = 'ready_to_post';
  res = await call(renderRoute2, { body: { campaign_id: UUID } });
  check('re-render reuses unchanged voice clips (no re-synthesis or re-upload)', uploads.length === 0 && res.payload.voiceover.reused === 5, { uploads, v: res.payload.voiceover });
  rows.campaigns[0].script_json.beats[1].voiceover = 'edited words';
  rows.campaigns[0].status = 'ready_to_post'; uploads.length = 0;
  res = await call(renderRoute2, { body: { campaign_id: UUID } });
  check('editing one beat re-voices only that beat', uploads.length === 1 && /vo-site1-/.test(uploads[0]), uploads);
  mock('api/_lib/tiktok-makeover/voice.js', { ...V, synthesize: async () => { throw new Error('quota exceeded'); } });
  delete require.cache[abs('api/tiktok-makeover/render.js')];
  const renderRoute3 = require(abs('api/tiktok-makeover/render.js'));
  seed();
  res = await call(renderRoute3, { body: { campaign_id: UUID } });
  check('a voice failure with a key set → 502 voiceover_failed, never a silent video', res.code === 502 && res.payload.code === 'voiceover_failed' && rows.campaigns[0].status === 'ready_to_render', res.payload);
  res = await call(renderRoute3, { body: { campaign_id: UUID, voiceover: false } });
  check('voiceover:false skips the voice step entirely', res.code === 200 && rows.campaigns[0].script_json.render.voiceover === 'none');
  clearEnv(); storageOn = false;

  // — publish —
  seed({ status: 'rendering' });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'x' } });
  check('publish: still rendering → 409', res.code === 409 && res.payload.code === 'not_ready_to_publish');
  seed({ status: 'ready_to_post', video_url: 'http://insecure.example.com/v.mp4' });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'x' } });
  check('publish: a non-https video link is refused', res.code === 422 && res.payload.code === 'video_not_public');
  seed({ status: 'ready_to_post', video_url: VIDEO });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: '   ' } });
  check('publish: an empty caption → 400', res.code === 400 && res.payload.field === 'caption');

  published.length = 0; publishPlan = a => ({ success: true, status: 'publishing', platformPostId: 'pid-' + a.platform });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'Austin glow-up', hashtags: ['#webdesign'], cross_post: { instagram: false, x: false } } });
  check('publish: TikTok only by default, with the video url', res.code === 200 && published.length === 1 && published[0].platform === 'TikTok' && published[0].videoUrl === VIDEO, published);
  check('publish: caption carries tags and hashtags', /Austin glow-up/.test(published[0].body) && /@t/.test(published[0].body) && /#webdesign/.test(published[0].body) && /#austin/i.test(published[0].body), published[0].body);
  check('publish: success → status published, result stored', rows.campaigns[0].status === 'published' && rows.campaigns[0].script_json.publish.results.tiktok.success === true);
  check('publish: tells the user to paste the live link back', res.payload.notes.some(n => /paste/i.test(n)), res.payload.notes);

  seed({ status: 'ready_to_post', video_url: VIDEO }); published.length = 0;
  publishPlan = a => (a.platform === 'Instagram' ? { success: false, status: 'not_connected', error: 'Instagram is not connected — missing Vercel env var(s): INSTAGRAM_USER_ID, INSTAGRAM_ACCESS_TOKEN.' } : { success: true, status: 'publishing' });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'cap', cross_post: { instagram: true, x: true } } });
  check('publish: cross-posts go out sequentially with their own platform tags', published.map(p => p.platform).join() === 'TikTok,Instagram,Twitter/X' && /@i/.test(published[1].body) && !/@t\b/.test(published[1].body), published.map(p => p.platform));
  check('publish: a not-connected platform does not stop the others and names its variables',
    res.payload.results.tiktok.success && res.payload.results.instagram.status === 'not_connected' && res.payload.missing_env.includes('INSTAGRAM_USER_ID') && res.payload.missing_env.includes('INSTAGRAM_ACCESS_TOKEN'), res.payload);
  seed({ status: 'ready_to_post', video_url: VIDEO });
  publishPlan = () => ({ success: false, status: 'failed', error: 'rejected' });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'cap' } });
  check('publish: every platform failing → status failed', rows.campaigns[0].status === 'failed' && res.payload.results.tiktok.success === false);
  publishPlan = () => ({ success: false, status: 'not_connected', error: 'TikTok is not connected — missing Vercel env var(s): TIKTOK_ACCESS_TOKEN.' });
  seed({ status: 'ready_to_post', video_url: VIDEO });
  res = await call(publishRoute, { body: { campaign_id: UUID, caption: 'cap' } });
  check('publish: nothing connected leaves the episode ready to post (not failed)', rows.campaigns[0].status === 'ready_to_post' && res.payload.missing_env.includes('TIKTOK_ACCESS_TOKEN'), rows.campaigns[0].status);

  // post link
  seed({ status: 'ready_to_post', video_url: VIDEO });
  res = await call(publishRoute, { body: { campaign_id: UUID, post_url: 'javascript:alert(1)' } });
  check('post link: javascript: is rejected', res.code === 400 && res.payload.field === 'post_url');
  res = await call(publishRoute, { body: { campaign_id: UUID, post_url: 'http://tiktok.com/x' } });
  check('post link: plain http is rejected', res.code === 400);
  res = await call(publishRoute, { body: { campaign_id: UUID, post_url: 'https://www.tiktok.com/@me/video/1' } });
  check('post link: saved and the episode becomes published', res.code === 200 && rows.campaigns[0].tiktok_post_url === 'https://www.tiktok.com/@me/video/1' && rows.campaigns[0].status === 'published');
  res = await call(publishRoute, { body: { campaign_id: UUID, post_url: '' } });
  check('post link: can be cleared', res.code === 200 && rows.campaigns[0].tiktok_post_url === null);
  authUser = { userId: UUID2, profile: {}, email: 'o@example.com' };
  res = await call(publishRoute, { body: { campaign_id: UUID, post_url: 'https://www.tiktok.com/@evil/video/1' } });
  check('post link: another user cannot write to my episode', res.code === 404 && rows.campaigns[0].tiktok_post_url === null);
  authUser = { userId: UUID, profile: {}, email: 'u@example.com' };

  /* ═══ 8. Files ═══ */
  section('Wiring');
  const fs = require('fs');
  const read = f => fs.readFileSync(abs(f), 'utf8');
  const vercel = JSON.parse(read('vercel.json'));
  check('vercel.json gives the nested routes the same function budget', vercel.functions['api/tiktok-makeover/*.js'] && vercel.functions['api/tiktok-makeover/*.js'].maxDuration >= 60);
  const csp = vercel.headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  check('CSP lets the page play the rendered MP4', /media-src [^;]*https:/.test(csp));
  check('dashboard route rewrites to the studio page', vercel.rewrites.some(r => r.source === '/dashboard/tiktok-makeover' && r.destination === '/agents/tiktok-siteflip.html'));
  check('hub links to the studio', /href="\/agents\/tiktok-siteflip\.html"/.test(read('web/hub.html')));
  check('Scotty knows about it', /tiktok-siteflip\.html/.test(read('web/scotty.html')));
  const envExample = read('.env.example');
  ['OUTSCRAPER_API_KEY', 'ELEVENLABS_API_KEY', 'TIKTOK_CLIENT_KEY', 'TIKTOK_REFRESH_TOKEN', 'INSTAGRAM_ACCESS_TOKEN', 'RENDER_WEBHOOK_URL', 'PAGESPEED_API_KEY'].forEach(v =>
    check(`.env.example documents ${v}`, new RegExp('^' + v + '=', 'm').test(envExample)));
  const migration = read('supabase-tiktok-makeover.sql');
  check('migration creates both tables with RLS', /create table if not exists (public\.)?tiktok_makeover_campaigns/i.test(migration) && /create table if not exists (public\.)?tiktok_makeover_targets/i.test(migration) &&
    (migration.match(/enable row level security/gi) || []).length >= 2);
  check('install-all includes the migration', read('supabase-install-all.sql').includes('tiktok_makeover_targets'));
  const page = read('web/agents/tiktok-siteflip.html');
  check('page loads auth + the studio script', /send-auth\.js/.test(page) && /tiktok-siteflip\.js/.test(page));
  check('studio script never writes untrusted HTML', !/\.innerHTML\s*=/.test(read('web/js/tiktok-siteflip.js')));

  global.fetch = realFetch;
  console.log(failures.length ? `\n${failures.length} FAILED:\n - ${failures.join('\n - ')}` : '\nALL ASSERTIONS PASSED');
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
