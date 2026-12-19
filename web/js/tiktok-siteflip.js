/**
 * TikTok SiteFlip Studio — the page logic for /agents/tiktok-siteflip.html.
 *
 * Four tabs over one "episode" (a tiktok_makeover_campaigns row):
 *   1. New Episode Setup     find the worst local sites (or add your own)
 *   2. Audit & Script Studio the three worst, their numbers, the 60 s script
 *   3. Video & Publish       the 9:16 render, caption, publish to TikTok/IG/X
 *   4. Zero-Pitch DM Queue   one non-pitch DM per featured business
 *
 * Reads and small edits go straight to Supabase under the account's own RLS
 * policies (supabase-tiktok-makeover.sql). Anything that spends money or posts
 * publicly goes through /api/tiktok-makeover/*, which checks the caller itself.
 *
 * The DOM is built with createElement/textContent throughout — business names
 * and URLs come from the open web and are never parsed as HTML.
 */
(function () {
  'use strict';

  var API = '/api/tiktok-makeover';

  /** Mirrors api/_lib/tiktok-makeover/shared.js BEATS (the server enforces the real budget). */
  var BEATS = [
    { id: 'hook',  label: 'Hook',   start: 0,  end: 4,  max: 12, hint: '0:00–0:04' },
    { id: 'site1', label: 'Site #1', start: 4,  end: 20, max: 42, hint: '0:04–0:20' },
    { id: 'site2', label: 'Site #2', start: 20, end: 36, max: 42, hint: '0:20–0:36' },
    { id: 'site3', label: 'Site #3', start: 36, end: 52, max: 42, hint: '0:36–0:52' },
    { id: 'cta',   label: 'CTA',    start: 52, end: 60, max: 22, hint: '0:52–1:00' },
  ];

  var STATUS_LABEL = {
    draft: 'Draft', auditing: 'Audited · script next', ready_to_render: 'Ready to render', rendering: 'Rendering',
    ready_to_post: 'Ready to post', published: 'Published', failed: 'Needs attention',
  };
  var STATUS_TONE = {
    draft: 'muted', auditing: 'cyan', ready_to_render: 'purple', rendering: 'amber', ready_to_post: 'green', published: 'green', failed: 'red',
  };
  var DM_ORDER = ['pending', 'copied', 'sent'];
  var DM_LABEL = { pending: 'Pending', copied: 'Copied', sent: 'Sent' };
  var TABS = [
    { id: 'setup',   label: 'New Episode Setup' },
    { id: 'studio',  label: 'Audit & Script Studio' },
    { id: 'publish', label: 'Video Preview & TikTok Publish' },
    { id: 'dms',     label: 'Zero-Pitch DM Queue' },
  ];

  var state = {
    tab: 'setup',
    caps: null,
    capsError: '',
    campaigns: [],
    campaign: null,
    targets: [],
    // Setup form
    form: { city: '', niche: '', count: 9, paste: '', manual: [blankRow(), blankRow(), blankRow()] },
    pool: [],            // candidates waiting to be audited
    busy: {},            // action name → true
    progress: '',        // one-line status while a long action runs
    notes: [],           // server notes from the last discover/audit
    script: null,        // working copy of script_json (edited in the studio)
    scriptDirty: false,
    scriptInfo: null,    // { source, warnings, claude_error, missing_env } from the last generation
    publishForm: null,   // { caption, hashtags, instagram, x, postUrl }
    publishResult: null,
    toasts: [],
    pollTimer: null,
  };

  function blankRow() { return { name: '', url: '', preview: '', instagram: '' }; }

  /* ───────────────────────────── helpers ───────────────────────────── */

  function el(tag, attrs) {
    var n = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    });
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function append(parent, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(parent, k); }); return; }
    parent.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /** An http(s) URL, normalised, or '' — the only form ever put in an href or src. */
  function safeUrl(raw, httpsOnly) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    try {
      var u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s);
      if (u.protocol === 'https:' || (!httpsOnly && u.protocol === 'http:')) return u.href;
    } catch (e) { /* not a URL */ }
    return '';
  }
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return String(u || ''); } }
  function words(s) { return String(s || '').trim().split(/\s+/).filter(Boolean).length; }
  function seconds(ms) { return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function tone(score) { return score < 40 ? 'red' : score < 65 ? 'amber' : 'green'; }

  var DM_FILL = '{post_url}';
  function fillDm(dm, postUrl) { return postUrl ? String(dm || '').split(DM_FILL).join(postUrl) : String(dm || ''); }

  function sb() {
    return window.Supabase && window.Supabase.getClient ? window.Supabase.getClient() : null;
  }
  function whenSupabaseReady() {
    if (window.Supabase && window.Supabase.ready) return Promise.resolve(window.Supabase.ready()).catch(function () { /* handled by sb() null */ });
    return Promise.resolve();
  }

  /** POST/GET to the API with the caller's session. Resolves { ok, status, data }. */
  function api(path, body, method) {
    var m = method || (body === undefined ? 'GET' : 'POST');
    return Promise.resolve(window.sendAuthHeaders ? window.sendAuthHeaders() : { 'Content-Type': 'application/json' }).then(function (headers) {
      return fetch(API + path, { method: m, headers: headers, body: m === 'GET' ? undefined : JSON.stringify(body || {}) });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok && res.status >= 500 && window.reportFailure && data.code !== 'migration_missing' && data.code !== 'missing_env') {
          window.reportFailure('TikTok SiteFlip ' + path + ' failed: ' + (data.error || res.status), { where: 'tiktok-siteflip.js', status: res.status });
        }
        return { ok: res.ok, status: res.status, data: data };
      });
    }).catch(function (e) {
      return { ok: false, status: 0, data: { error: 'Could not reach the server (' + (e && e.message ? e.message : 'network error') + ').' } };
    });
  }

  function toast(kind, text, detail) {
    var t = { id: Date.now() + Math.random(), kind: kind, text: text, detail: detail || [] };
    state.toasts.push(t);
    renderToasts();
    setTimeout(function () { dismissToast(t.id); }, kind === 'error' ? 20000 : 7000);
  }
  function dismissToast(id) {
    state.toasts = state.toasts.filter(function (t) { return t.id !== id; });
    renderToasts();
  }

  function setBusy(name, on, progress) {
    if (on) state.busy[name] = true; else delete state.busy[name];
    state.progress = on ? (progress || '') : '';
    render();
  }

  /* ───────────────────────────── data ───────────────────────────── */

  function loadCaps() {
    return api('/status', undefined, 'GET').then(function (r) {
      if (r.ok) { state.caps = r.data.capabilities; state.capsError = ''; }
      else state.capsError = r.data.error || 'Could not check which services are connected.';
    });
  }

  function loadCampaigns() {
    var c = sb();
    if (!c) return Promise.resolve();
    return c.from('tiktok_makeover_campaigns').select('*').order('created_at', { ascending: false }).limit(30).then(function (r) {
      if (r.error) { migrationOrError(r.error); return; }
      state.campaigns = r.data || [];
    });
  }

  function migrationOrError(err) {
    var msg = String((err && (err.message || err.code)) || err);
    if (/does not exist|schema cache|42P01|PGRST205/i.test(msg)) {
      toast('error', 'The TikTok SiteFlip tables are not installed yet.', ['Run supabase-tiktok-makeover.sql (or supabase-install-all.sql) in the Supabase SQL editor, then reload.']);
    } else {
      toast('error', 'Could not load your episodes: ' + msg);
    }
  }

  function openCampaign(id, tab) {
    var c = sb();
    if (!c || !id) { state.campaign = null; state.targets = []; state.script = null; render(); return Promise.resolve(); }
    return Promise.all([
      c.from('tiktok_makeover_campaigns').select('*').eq('id', id).limit(1),
      c.from('tiktok_makeover_targets').select('*').eq('campaign_id', id).order('rank', { ascending: true }),
    ]).then(function (res) {
      if (res[0].error || !res[0].data || !res[0].data[0]) { toast('error', 'That episode could not be opened.'); return; }
      setCampaign(res[0].data[0], res[1].data || []);
      state.tab = tab || defaultTab(state.campaign, state.targets);
      render();
    });
  }

  function setCampaign(campaign, targets) {
    var sameCampaign = state.campaign && state.campaign.id === campaign.id;
    state.campaign = campaign;
    if (targets) state.targets = targets;
    // Keep an unsaved script edit across a status refresh of the same episode.
    if (!(sameCampaign && state.scriptDirty)) {
      state.script = campaign.script_json ? JSON.parse(JSON.stringify(campaign.script_json)) : null;
      state.scriptDirty = false;
    }
    state.publishForm = null;
    var i = state.campaigns.findIndex(function (x) { return x.id === campaign.id; });
    if (i >= 0) state.campaigns[i] = campaign; else state.campaigns.unshift(campaign);
    managePolling();
  }

  function defaultTab(c, targets) {
    if (!c) return 'setup';
    if (c.status === 'draft' || !targets.length) return 'setup';
    if (c.status === 'auditing' || c.status === 'ready_to_render') return 'studio';
    return 'publish';
  }

  function refreshCampaign() {
    var c = sb();
    if (!c || !state.campaign) return Promise.resolve();
    var id = state.campaign.id;
    return Promise.all([
      c.from('tiktok_makeover_campaigns').select('*').eq('id', id).limit(1),
      c.from('tiktok_makeover_targets').select('*').eq('campaign_id', id).order('rank', { ascending: true }),
    ]).then(function (res) {
      if (res[0].data && res[0].data[0]) setCampaign(res[0].data[0], res[1].data || state.targets);
    });
  }

  function managePolling() {
    var rendering = state.campaign && state.campaign.status === 'rendering';
    if (rendering && !state.pollTimer) {
      state.pollTimer = setInterval(function () {
        var before = state.campaign && state.campaign.status;
        refreshCampaign().then(function () {
          if (!state.campaign) return;
          if (state.campaign.status !== before) {
            if (state.campaign.status === 'ready_to_post') toast('ok', 'The video is rendered and ready to post.');
            if (state.campaign.status === 'failed') toast('error', 'The render failed.', [renderState().error || 'See the render tracker.']);
            render();
          } else {
            renderTracker();
          }
        });
      }, 5000);
    } else if (!rendering && state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderState() { return (state.campaign && state.campaign.script_json && state.campaign.script_json.render) || {}; }

  /* ───────────────────────────── actions ───────────────────────────── */

  function manualPayload() {
    return state.form.manual.filter(function (r) { return r.url.trim(); }).map(function (r) {
      return { business_name: r.name.trim(), website_url: r.url.trim(), webese_preview_url: r.preview.trim(), instagram_handle: r.instagram.trim() };
    });
  }

  /** Find sites (if a directory key is set) → audit the pool → open the studio. */
  function findWorstSites() {
    var f = state.form;
    if (!f.city.trim() || !f.niche.trim()) { toast('error', 'Enter a city and a niche first.'); return; }
    setBusy('find', true, 'Searching for ' + f.niche + ' in ' + f.city + '…');
    var body = { city: f.city.trim(), niche: f.niche.trim(), count: Number(f.count) || 9 };
    if (state.campaign && state.campaign.status === 'draft') body.campaign_id = state.campaign.id;
    // Pasted CSV travels as text; typed rows as records, so a CSV header never reinterprets them.
    if (f.paste.trim()) body.manual = f.paste;
    var typed = manualPayload();
    if (typed.length) body.manual_rows = typed;

    api('/discover', body).then(function (r) {
      if (!r.ok) { setBusy('find', false); toast('error', r.data.error || 'The search failed.'); return; }
      var d = r.data;
      state.notes = (d.notes || []).slice();
      setCampaign(d.campaign, state.targets);
      state.pool = d.candidates || [];
      if (d.missing_env && d.missing_env.length) state.notes.push('Add ' + d.missing_env.join(' / ') + ' to search the web for sites automatically.');
      if (state.pool.length < 3) {
        setBusy('find', false);
        toast('error', 'Only ' + plural(state.pool.length, 'usable site') + ' found — an episode needs 3. Add more below.');
        render();
        return;
      }
      auditPool();
    });
  }

  function auditPool() {
    if (!state.campaign) { toast('error', 'Open or create an episode first.'); return; }
    if (state.pool.length < 3) { toast('error', 'Add at least 3 sites to compare.'); return; }
    setBusy('audit', true, 'Auditing ' + plural(Math.min(state.pool.length, 10), 'site') + ' on mobile — this takes 1–2 minutes…');
    api('/audit', { campaign_id: state.campaign.id, targets: state.pool }).then(function (r) {
      if (!r.ok) {
        setBusy('audit', false);
        toast('error', r.data.error || 'The audit failed.', r.data.notes || []);
        return;
      }
      state.notes = r.data.notes || [];
      setCampaign(r.data.campaign, r.data.targets);
      state.tab = 'studio';
      setBusy('audit', false);
      toast('ok', 'Found the 3 worst sites. Review them, then write the script.', state.notes);
    });
  }

  function addManualToPool() {
    var rows = manualPayload();
    if (rows.length < 1) { toast('error', 'Enter at least one website address.'); return; }
    if (!state.form.city.trim() || !state.form.niche.trim()) { toast('error', 'Enter a city and a niche first — they name the episode.'); return; }
    // Manual sites go through discover so they are validated and checked live, and so the episode exists.
    setBusy('find', true, 'Checking your sites…');
    var body = { city: state.form.city.trim(), niche: state.form.niche.trim(), manual: rows, require_social: false, count: 12 };
    if (state.campaign && state.campaign.status === 'draft') body.campaign_id = state.campaign.id;
    api('/discover', body).then(function (r) {
      if (!r.ok) { setBusy('find', false); toast('error', r.data.error || 'Those sites could not be checked.'); return; }
      setCampaign(r.data.campaign, state.targets);
      var seen = {};
      state.pool.forEach(function (c) { seen[hostOf(c.website_url)] = true; });
      (r.data.candidates || []).forEach(function (c) { if (!seen[hostOf(c.website_url)]) { state.pool.push(c); seen[hostOf(c.website_url)] = true; } });
      state.notes = r.data.notes || [];
      setBusy('find', false);
      if (state.pool.length >= 3) auditPool(); else toast('error', 'You have ' + plural(state.pool.length, 'site') + ' — add ' + (3 - state.pool.length) + ' more.');
    });
  }

  function newEpisode() {
    state.campaign = null; state.targets = []; state.script = null; state.pool = []; state.notes = [];
    state.scriptDirty = false; state.scriptInfo = null; state.publishForm = null; state.publishResult = null;
    state.tab = 'setup';
    managePolling();
    render();
  }

  function generateScript() {
    if (state.scriptDirty && !window.confirm('You have unsaved edits to the script. Writing a new one will replace them. Continue?')) return;
    setBusy('script', true, 'Writing the 60-second script…');
    api('/generate-script', { campaign_id: state.campaign.id }).then(function (r) {
      setBusy('script', false);
      if (!r.ok) { toast('error', r.data.error || 'The script could not be written.'); return; }
      state.scriptDirty = false;
      setCampaign(r.data.campaign, state.targets);
      state.scriptInfo = { source: r.data.source, warnings: r.data.warnings || [], claude_error: r.data.claude_error, missing_env: r.data.missing_env || [] };
      return refreshCampaign().then(function () { render(); });
    });
  }

  /** Flag unsaved script edits and light up the Save button without re-rendering (which would drop focus). */
  function markDirty() {
    state.scriptDirty = true;
    var b = $('#save-script');
    if (b) { b.disabled = false; b.textContent = 'Save edits'; }
  }

  function saveScript(quiet) {
    var c = sb();
    if (!c || !state.campaign || !state.script) return Promise.resolve(false);
    syncScriptFromDom();
    var next = JSON.parse(JSON.stringify(state.script));
    // Edited words invalidate that beat's voiceover clip.
    var old = (state.campaign.script_json && state.campaign.script_json.beats) || [];
    (next.beats || []).forEach(function (b) {
      var o = old.find(function (x) { return x.id === b.id; });
      if (o && o.voiceover !== b.voiceover) { delete b.audio_url; delete b.audio_hash; }
    });
    return c.from('tiktok_makeover_campaigns').update({ script_json: next }).eq('id', state.campaign.id).select().then(function (r) {
      if (r.error) { toast('error', 'The script could not be saved: ' + r.error.message); return false; }
      setCampaign(r.data[0], state.targets);
      state.scriptDirty = false;
      if (!quiet) toast('ok', 'Script saved.');
      render();
      return true;
    });
  }

  /** Pull every edited field in the studio into state.script. */
  function syncScriptFromDom() {
    if (!state.script || !state.script.beats) return;
    state.script.beats.forEach(function (b) {
      var vo = $('[data-beat-vo="' + b.id + '"]');
      var os = $('[data-beat-os="' + b.id + '"]');
      var co = $('[data-beat-co="' + b.id + '"]');
      if (vo) b.voiceover = vo.value.trim();
      if (os) b.on_screen = os.value.trim();
      if (co) b.callouts = co.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
    });
  }

  function queueRender(voiceover) {
    var over = overBudget();
    if (over.length && !window.confirm(over.join(', ') + ' ' + (over.length === 1 ? 'is' : 'are') + ' over the word budget and will be cut to fit. Continue?')) return;
    var missing = state.targets.filter(function (t) { return !safeUrl(t.webese_preview_url); });
    if (missing.length) { toast('error', 'Add the Webese.ai preview link for ' + missing.map(function (t) { return t.business_name; }).join(', ') + ' first.'); return; }
    setBusy('render', true, voiceover ? 'Voicing the script and queuing the render…' : 'Queuing the render…');
    var go = state.scriptDirty ? saveScript(true) : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) { setBusy('render', false); return; }
      return api('/render', { campaign_id: state.campaign.id, voiceover: voiceover }).then(function (r) {
        setBusy('render', false);
        if (!r.ok) { toast('error', r.data.error || 'The render could not be queued.', r.data.missing_env || []); return; }
        setCampaign(r.data.campaign, state.targets);
        state.tab = 'publish';
        toast('ok', 'Render queued.', r.data.notes || []);
        render();
      });
    });
  }

  function savePreview(target, value, input) {
    var url = value.trim() ? safeUrl(value) : '';
    if (value.trim() && !url) { toast('error', 'That is not a web address.'); input.classList.add('bad'); return; }
    input.classList.remove('bad');
    var c = sb();
    if (!c) return;
    c.from('tiktok_makeover_targets').update({ webese_preview_url: url || null }).eq('id', target.id).select().then(function (r) {
      if (r.error) { toast('error', 'Could not save the preview link: ' + r.error.message); return; }
      target.webese_preview_url = url || null;
      toast('ok', 'Preview link saved for ' + target.business_name + '.');
    });
  }

  function publishForm() {
    if (!state.publishForm) {
      var s = (state.campaign && state.campaign.script_json) || {};
      state.publishForm = {
        caption: s.caption || '',
        hashtags: (s.hashtags || []).join(' '),
        instagram: false,
        x: false,
        postUrl: (state.campaign && state.campaign.tiktok_post_url) || '',
      };
    }
    return state.publishForm;
  }

  function publish() {
    var f = publishForm();
    if (!f.caption.trim()) { toast('error', 'Write a caption first.'); return; }
    setBusy('publish', true, 'Sending to TikTok' + (f.instagram || f.x ? ' and the cross-posts' : '') + '… (Instagram can take up to 90 seconds)');
    var tags = f.hashtags.split(/[\s,]+/).map(function (h) { return h.replace(/^#+/, ''); }).filter(Boolean);
    api('/publish', { campaign_id: state.campaign.id, caption: f.caption.trim(), hashtags: tags, cross_post: { instagram: f.instagram, x: f.x } }).then(function (r) {
      setBusy('publish', false);
      if (!r.ok) { toast('error', r.data.error || 'Publishing failed.'); return; }
      state.publishResult = r.data;
      setCampaign(r.data.campaign, state.targets);
      state.publishForm = null;
      var any = Object.keys(r.data.results || {}).some(function (k) { return r.data.results[k].success; });
      toast(any ? 'ok' : 'error', any ? 'Sent.' : 'Nothing was published.', (r.data.notes || []).concat(r.data.missing_env && r.data.missing_env.length ? ['Add: ' + r.data.missing_env.join(', ')] : []));
      render();
    });
  }

  function recordPostUrl() {
    var f = publishForm();
    var url = f.postUrl.trim() ? safeUrl(f.postUrl, true) : '';
    if (f.postUrl.trim() && !url) { toast('error', 'Paste the full https:// link to the TikTok post.'); return; }
    setBusy('posturl', true);
    api('/publish', { campaign_id: state.campaign.id, post_url: url }).then(function (r) {
      setBusy('posturl', false);
      if (!r.ok) { toast('error', r.data.error || 'The link could not be saved.'); return; }
      setCampaign(r.data.campaign, state.targets);
      toast('ok', url ? 'Post link saved — your DMs now carry it.' : 'Post link cleared.');
      render();
    });
  }

  function setDmStatus(target, status) {
    var c = sb();
    if (!c) return Promise.resolve();
    return c.from('tiktok_makeover_targets').update({ dm_status: status }).eq('id', target.id).select().then(function (r) {
      if (r.error) { toast('error', 'Could not update the status: ' + r.error.message); return; }
      target.dm_status = status;
      render();
    });
  }

  function copyDm(target) {
    var url = state.campaign && state.campaign.tiktok_post_url;
    if (!url && !window.confirm('There is no TikTok post link yet, so this DM would contain the placeholder {post_url}. Copy it anyway?')) return;
    var text = fillDm(target.dm_message, url);
    var done = function () {
      toast('ok', 'DM copied for ' + target.business_name + '.');
      if (target.dm_status === 'pending') setDmStatus(target, 'copied');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    var ta = el('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('error', 'Copying is blocked in this browser — select the message and copy it by hand.'); }
    document.body.removeChild(ta);
  }

  function overBudget() {
    if (!state.script || !state.script.beats) return [];
    syncScriptFromDom();
    return BEATS.filter(function (b) {
      var beat = state.script.beats.find(function (x) { return x.id === b.id; });
      return beat && words(beat.voiceover) > b.max;
    }).map(function (b) { return b.label; });
  }

  /* ───────────────────────────── views ───────────────────────────── */

  function render() {
    var root = $('#app');
    if (!root) return;
    clear(root);
    root.appendChild(viewHeader());
    root.appendChild(viewConnections());
    root.appendChild(viewTabs());
    var panel = el('section', { class: 'panel', role: 'tabpanel' });
    if (state.tab === 'setup') panel.appendChild(viewSetup());
    else if (!state.campaign) panel.appendChild(viewNoEpisode());
    else if (state.tab === 'studio') panel.appendChild(viewStudio());
    else if (state.tab === 'publish') panel.appendChild(viewPublish());
    else panel.appendChild(viewDms());
    root.appendChild(panel);
    renderToasts();
  }

  function renderToasts() {
    var box = $('#toasts');
    if (!box) return;
    clear(box);
    state.toasts.forEach(function (t) {
      box.appendChild(el('div', { class: 'toast ' + t.kind, role: t.kind === 'error' ? 'alert' : 'status' },
        el('div', { class: 'toast-body' },
          el('strong', { text: t.text }),
          t.detail.length ? el('ul', null, t.detail.map(function (d) { return el('li', { text: d }); })) : null),
        el('button', { class: 'toast-x', 'aria-label': 'Dismiss', text: '×', onclick: function () { dismissToast(t.id); } })));
    });
  }

  function chip(text, toneName, title) {
    return el('span', { class: 'chip ' + (toneName || 'muted'), title: title || null, text: text });
  }

  function viewHeader() {
    var c = state.campaign;
    var select = el('select', { class: 'episode-select', 'aria-label': 'Episode', onchange: function (e) { var v = e.target.value; if (v === '__new') newEpisode(); else openCampaign(v); } },
      el('option', { value: '__new', text: '＋ New episode' }),
      state.campaigns.map(function (x) {
        return el('option', { value: x.id, text: (x.title || 'Untitled') + ' · ' + (STATUS_LABEL[x.status] || x.status), selected: c && c.id === x.id });
      }));
    if (!c) select.value = '__new';
    return el('header', { class: 'studio-head glass' },
      el('div', null,
        el('h1', { class: 'title', text: 'TikTok SiteFlip Studio' }),
        el('p', { class: 'tagline', text: 'Turn the worst local websites into 60-second 9:16 makeover videos, post them, and send each business a zero-pitch DM.' })),
      el('div', { class: 'head-right' },
        select,
        c ? chip(STATUS_LABEL[c.status] || c.status, STATUS_TONE[c.status]) : null));
  }

  function viewConnections() {
    var caps = state.caps;
    var box = el('details', { class: 'connections glass' });
    if (!caps) {
      box.appendChild(el('summary', { text: state.capsError || 'Checking connections…' }));
      return box;
    }
    var order = [
      ['discovery', 'Site search'], ['audit', 'PageSpeed audit'], ['script', 'AI script (Claude)'], ['voiceover', 'Voiceover (ElevenLabs)'],
      ['storage', 'Video storage (R2)'], ['render', 'Render worker'], ['tiktok', 'TikTok'], ['instagram', 'Instagram Reels'], ['x', 'X'],
    ];
    var blocking = !caps.storage.ready;
    var fallbacks = order.filter(function (o) { return !caps[o[0]].ready && caps[o[0]].fallback; }).length;
    box.open = blocking;
    box.appendChild(el('summary', null,
      blocking ? chip('Setup needed', 'red') : fallbacks ? chip(plural(fallbacks, 'service') + ' on fallback', 'amber') : chip('All connected', 'green'),
      el('span', { text: blocking ? ' Video storage is not configured — rendering is blocked.' : ' Connections' })));
    var grid = el('div', { class: 'conn-grid' });
    order.forEach(function (o) {
      var cap = caps[o[0]];
      var ready = cap.ready || (o[0] === 'render' && cap.mode === 'queue');
      var kind = cap.ready ? 'green' : (o[0] === 'storage' ? 'red' : (cap.fallback ? 'amber' : 'muted'));
      grid.appendChild(el('div', { class: 'conn' },
        el('div', { class: 'conn-top' }, el('strong', { text: o[1] }), chip(cap.ready ? (o[0] === 'discovery' ? cap.provider.replace('_', ' ') : 'Connected') : (o[0] === 'render' ? 'Queue mode' : 'Not set'), ready && o[0] !== 'render' ? 'green' : kind)),
        cap.missing && cap.missing.length ? el('div', { class: 'conn-missing' }, 'Add ', el('code', { text: cap.missing.join(', ') })) : null,
        !cap.ready && cap.fallback ? el('div', { class: 'conn-fallback', text: 'Until then: ' + cap.fallback }) : null,
        o[0] === 'render' && cap.note ? el('div', { class: 'conn-fallback', text: cap.note }) : null));
    });
    box.appendChild(grid);
    return box;
  }

  function viewTabs() {
    var bar = el('nav', { class: 'tabs', role: 'tablist' });
    TABS.forEach(function (t, i) {
      var locked = t.id !== 'setup' && !state.campaign;
      bar.appendChild(el('button', {
        class: 'tab' + (state.tab === t.id ? ' active' : '') + (locked ? ' locked' : ''), role: 'tab', 'aria-selected': state.tab === t.id ? 'true' : 'false',
        onclick: function () { state.tab = t.id; render(); },
      }, el('span', { class: 'tab-n', text: String(i + 1) }), t.label));
    });
    return bar;
  }

  function viewNoEpisode() {
    return el('div', { class: 'empty' },
      el('h3', { text: 'No episode open' }),
      el('p', { text: 'Start a new episode in step 1, or pick an earlier one from the menu at the top.' }),
      el('button', { class: 'btn primary', text: 'Start a new episode', onclick: function () { state.tab = 'setup'; render(); } }));
  }

  /* ── 1. Setup ─────────────────────────────────────────────────────── */

  function field(label, input, hint) {
    return el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), input, hint ? el('span', { class: 'hint', text: hint }) : null);
  }
  function bound(tag, attrs, obj, key) {
    var n = el(tag, attrs);
    n.value = obj[key] == null ? '' : obj[key];
    n.addEventListener('input', function () { obj[key] = n.value; });
    return n;
  }

  function viewSetup() {
    var f = state.form;
    var busy = state.busy.find || state.busy.audit;
    var wrap = el('div', { class: 'setup-grid' });

    var find = el('div', { class: 'card glass' },
      el('h2', { text: 'Find the 3 worst sites' }),
      el('p', { class: 'muted', text: 'Pick a city and a niche. We search for local businesses with a live website and a social account, audit every one on mobile, and keep the three worst.' }),
      el('div', { class: 'row' },
        field('City', bound('input', { type: 'text', placeholder: 'Austin', maxlength: '80' }, f, 'city')),
        field('Niche', bound('input', { type: 'text', placeholder: 'plumbers', maxlength: '80' }, f, 'niche')),
        field('Sites to compare', bound('input', { type: 'number', min: '3', max: '12' }, f, 'count'), '3–12; the worst 3 are featured')),
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary big', disabled: busy, text: busy ? 'Working…' : '🔎 Find 3 Worst Sites', onclick: findWorstSites }),
        state.progress ? el('span', { class: 'progress', text: state.progress }) : null),
      state.caps && !state.caps.discovery.ready ? el('p', { class: 'warn', text: 'No directory key is set (' + state.caps.discovery.missing[0] + '), so search is off — add your sites by hand on the right, or paste a list below.' }) : null,
      state.notes.length ? el('ul', { class: 'notes' }, state.notes.map(function (n) { return el('li', { text: n }); })) : null,
      el('details', { class: 'paste' },
        el('summary', { text: 'Paste a list or upload a CSV' }),
        el('p', { class: 'hint', text: 'One URL per line, or CSV columns: business_name, website_url, instagram_handle, facebook_url, tiktok_handle, webese_preview_url.' }),
        bound('textarea', { rows: '5', placeholder: 'https://example.com\nJoe\'s Plumbing, joesplumbing.com, joesplumbing' }, f, 'paste'),
        el('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', 'aria-label': 'Upload a CSV', onchange: function (e) {
          var file = e.target.files && e.target.files[0];
          if (!file) return;
          if (file.size > 256 * 1024) { toast('error', 'That file is too large (256 KB max).'); return; }
          var rd = new FileReader();
          rd.onload = function () { f.paste = String(rd.result || ''); render(); };
          rd.readAsText(file);
        } })));

    var manual = el('div', { class: 'card glass' },
      el('h2', { text: 'Quick-add your own sites' }),
      el('p', { class: 'muted', text: 'Already know three bad sites? Add them with their Webese.ai preview links and skip the search.' }),
      f.manual.map(function (row, i) {
        return el('div', { class: 'manual-row' },
          el('span', { class: 'rank-dot', text: String(i + 1) }),
          el('div', { class: 'manual-fields' },
            bound('input', { type: 'text', placeholder: 'Live website, e.g. joesplumbing.com', 'aria-label': 'Live website ' + (i + 1) }, row, 'url'),
            bound('input', { type: 'text', placeholder: 'Webese.ai preview URL', 'aria-label': 'Webese.ai preview ' + (i + 1) }, row, 'preview'),
            el('div', { class: 'two' },
              bound('input', { type: 'text', placeholder: 'Business name (optional)', 'aria-label': 'Business name ' + (i + 1) }, row, 'name'),
              bound('input', { type: 'text', placeholder: '@instagram (optional)', 'aria-label': 'Instagram handle ' + (i + 1) }, row, 'instagram'))));
      }),
      el('div', { class: 'actions' },
        el('button', { class: 'btn', disabled: busy, text: 'Audit these sites', onclick: addManualToPool })));

    wrap.appendChild(find);
    wrap.appendChild(manual);

    if (state.pool.length) {
      wrap.appendChild(el('div', { class: 'card glass wide' },
        el('div', { class: 'card-head' },
          el('h2', { text: 'Candidates (' + state.pool.length + ')' }),
          el('button', { class: 'btn primary', disabled: busy || state.pool.length < 3, text: 'Audit & pick the 3 worst', onclick: auditPool })),
        el('div', { class: 'table-wrap' }, el('table', { class: 'table' },
          el('thead', null, el('tr', null, ['Business', 'Website', 'Socials', ''].map(function (h) { return el('th', { text: h }); }))),
          el('tbody', null, state.pool.map(function (c, i) {
            var socials = [c.instagram_handle ? '@' + c.instagram_handle + ' (IG)' : '', c.tiktok_handle ? '@' + c.tiktok_handle + ' (TikTok)' : '', c.facebook_url ? 'Facebook' : ''].filter(Boolean);
            return el('tr', null,
              el('td', { text: c.business_name }),
              el('td', null, safeUrl(c.website_url) ? el('a', { href: safeUrl(c.website_url), target: '_blank', rel: 'noopener noreferrer', text: hostOf(c.website_url) }) : c.website_url),
              el('td', { text: socials.length ? socials.join(' · ') : 'none found' }),
              el('td', null, el('button', { class: 'btn small ghost', 'aria-label': 'Remove ' + c.business_name, text: 'Remove', onclick: function () { state.pool.splice(i, 1); render(); } })));
          }))))));
    }
    return wrap;
  }

  /* ── 2. Audit & Script Studio ─────────────────────────────────────── */

  function scoreRing(score) {
    var t = tone(score);
    var ring = el('div', { class: 'ring ' + t, style: '--pct:' + Math.max(0, Math.min(100, score)) + ';' }, el('span', { text: String(score) }));
    ring.setAttribute('role', 'img');
    ring.setAttribute('aria-label', 'Audit score ' + score + ' out of 100');
    return ring;
  }

  function viewTargetCard(t) {
    var issues = Array.isArray(t.mobile_issues) ? t.mobile_issues : [];
    var site = safeUrl(t.website_url);
    var previewInput = el('input', { type: 'url', placeholder: 'https://… Webese.ai preview', 'aria-label': 'Webese.ai preview for ' + t.business_name, value: t.webese_preview_url || '' });
    previewInput.addEventListener('change', function () { savePreview(t, previewInput.value, previewInput); });
    return el('article', { class: 'target glass' },
      el('div', { class: 'target-top' },
        el('span', { class: 'rank-badge', text: '#' + t.rank }),
        el('div', { class: 'target-name' },
          el('h3', { text: t.business_name }),
          site ? el('a', { href: site, target: '_blank', rel: 'noopener noreferrer', text: hostOf(t.website_url) + ' ↗' }) : el('span', { text: t.website_url })),
        scoreRing(t.audit_score)),
      el('div', { class: 'metrics' },
        el('div', null, el('b', { class: tone(t.audit_score === 0 ? 0 : (t.load_time_ms > 4000 ? 0 : t.load_time_ms > 2500 ? 50 : 100)), text: seconds(t.load_time_ms) + 's' }), el('span', { text: 'live load time' })),
        el('div', null, el('b', { class: tone(t.audit_score), text: t.audit_score + '/100' }), el('span', { text: 'mobile score' })),
        el('div', null, el('b', { text: String(issues.length) }), el('span', { text: 'issues' }))),
      el('div', { class: 'pills' }, issues.length ? issues.map(function (i) {
        return el('span', { class: 'pill ' + (i.severity === 'high' ? 'red' : i.severity === 'medium' ? 'amber' : 'muted'), title: i.detail || null, text: i.label });
      }) : el('span', { class: 'muted', text: 'No issues recorded.' })),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Webese.ai preview link' }), previewInput,
        el('span', { class: 'hint', text: 'Shown as the AFTER in the video. Saved when you leave the box.' })),
      el('div', { class: 'socials' },
        t.instagram_handle ? chip('IG @' + t.instagram_handle, 'purple') : null,
        t.tiktok_handle ? chip('TikTok @' + t.tiktok_handle, 'cyan') : null,
        t.facebook_url ? chip('Facebook', 'cyan') : null,
        !t.instagram_handle && !t.tiktok_handle && !t.facebook_url ? chip('No social found — no DM route', 'amber') : null));
  }

  function viewStudio() {
    var c = state.campaign;
    var wrap = el('div', { class: 'studio' });
    if (!state.targets.length) {
      wrap.appendChild(el('div', { class: 'empty' },
        el('h3', { text: 'No sites audited yet' }),
        el('p', { text: 'Run the search or audit your own sites in step 1.' }),
        el('button', { class: 'btn primary', text: 'Go to setup', onclick: function () { state.tab = 'setup'; render(); } })));
      return wrap;
    }
    wrap.appendChild(el('div', { class: 'targets' }, state.targets.map(viewTargetCard)));

    var locked = c.status === 'rendering' || c.status === 'published';
    var head = el('div', { class: 'card-head' },
      el('div', null,
        el('h2', { text: '60-second script' }),
        state.scriptInfo ? scriptBadge() : (state.script ? chip(state.script.source === 'claude' ? 'Written by Claude' : 'Template script', state.script.source === 'claude' ? 'purple' : 'amber') : null)),
      el('div', { class: 'actions' },
        el('button', { class: 'btn', disabled: state.busy.script || locked, text: state.script ? '↻ Rewrite with AI' : '✨ Write the script', onclick: generateScript }),
        state.script ? el('button', { class: 'btn', id: 'save-script', disabled: !state.scriptDirty || locked, text: state.scriptDirty ? 'Save edits' : 'Saved', onclick: function () { saveScript(); } }) : null));
    var card = el('div', { class: 'card glass' }, head);
    if (state.progress && state.busy.script) card.appendChild(el('p', { class: 'progress', text: state.progress }));
    if (state.scriptInfo) {
      var si = state.scriptInfo;
      if (si.missing_env.length) card.appendChild(el('p', { class: 'warn', text: 'Template script used — add ' + si.missing_env.join(', ') + ' for AI-written scripts.' }));
      if (si.claude_error) card.appendChild(el('p', { class: 'warn', text: 'Claude could not be used (' + si.claude_error + '), so a template script was written.' }));
      if (si.warnings.length) card.appendChild(el('ul', { class: 'notes' }, si.warnings.map(function (w) { return el('li', { text: w }); })));
    }

    if (!state.script || !state.script.beats) {
      card.appendChild(el('p', { class: 'muted', text: 'Write the script to get five timed beats — hook, three roasts with the Webese.ai reveal, and the call to action — plus the caption and the DMs.' }));
    } else {
      var total = 0;
      state.script.beats.forEach(function (b) { total += words(b.voiceover); });
      card.appendChild(el('p', { class: 'muted', text: 'About ' + total + ' spoken words ≈ ' + Math.round(total / 2.6) + ' seconds of voice across a 60-second video. Each beat is voiced separately so it stays inside its own window.' }));
      BEATS.forEach(function (slot) {
        var beat = state.script.beats.find(function (x) { return x.id === slot.id; });
        if (!beat) return;
        var isSite = slot.id.indexOf('site') === 0;
        var vo = el('textarea', { rows: isSite ? '4' : '2', 'data-beat-vo': slot.id, 'aria-label': slot.label + ' voiceover', maxlength: '600', value: beat.voiceover || '' });
        var counter = el('span', { class: 'counter' });
        function count() {
          var n = words(vo.value);
          counter.textContent = n + ' / ' + slot.max + ' words';
          counter.className = 'counter' + (n > slot.max ? ' over' : '');
        }
        vo.addEventListener('input', function () { count(); markDirty(); });
        count();
        card.appendChild(el('div', { class: 'beat' },
          el('div', { class: 'beat-head' }, el('strong', { text: slot.label }), el('span', { class: 'beat-time', text: slot.hint }), counter),
          vo,
          el('div', { class: 'two' },
            el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'On-screen headline' }),
              el('input', { type: 'text', 'data-beat-os': slot.id, maxlength: '60', value: beat.on_screen || '', oninput: markDirty })),
            isSite ? el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Red roast stickers (comma-separated, max 3)' }),
              el('input', { type: 'text', 'data-beat-co': slot.id, value: (beat.callouts || []).join(', '), oninput: markDirty })) : null)));
      });

      var hasVoice = state.caps ? state.caps.voiceover.ready : true;
      card.appendChild(el('div', { class: 'render-bar' },
        el('div', null,
          el('strong', { text: 'Ready to make the video?' }),
          el('p', { class: 'muted', text: hasVoice ? 'Voices every beat with ElevenLabs, then queues the 9:16 render.' : 'ELEVENLABS_API_KEY is not set, so the video will have kinetic captions and no voiceover.' })),
        el('div', { class: 'actions' },
          hasVoice ? el('button', { class: 'btn primary big', disabled: state.busy.render || locked, text: state.busy.render ? 'Working…' : '🎙 Voice it & render', onclick: function () { queueRender(true); } }) : null,
          el('button', { class: 'btn' + (hasVoice ? '' : ' primary big'), disabled: state.busy.render || locked, text: hasVoice ? 'Render without voice' : '🎬 Render with captions only', onclick: function () { queueRender(false); } }))));
    }
    wrap.appendChild(card);
    return wrap;
  }

  function scriptBadge() {
    var si = state.scriptInfo;
    return chip(si.source === 'claude' ? 'Written by Claude' : 'Template script', si.source === 'claude' ? 'purple' : 'amber');
  }

  /* ── 3. Video & publish ───────────────────────────────────────────── */

  var STEPS = [
    ['queued', 'Queued'], ['capturing', 'Recording the sites'], ['rendering', 'Rendering the video'], ['done', 'Ready'],
  ];

  function trackerView() {
    var c = state.campaign;
    var r = renderState();
    var box = el('div', { class: 'tracker', id: 'tracker' });
    if (!r.state) {
      box.appendChild(el('p', { class: 'muted', text: c.status === 'published' || c.status === 'ready_to_post' ? 'This episode was rendered earlier.' : 'No render has been queued yet.' }));
      return box;
    }
    var idx = STEPS.findIndex(function (s) { return s[0] === r.state; });
    var failed = r.state === 'failed';
    var steps = el('ol', { class: 'steps' }, STEPS.map(function (s, i) {
      var cls = failed ? (i === 0 ? 'done' : '') : (r.state === 'done' || i < idx ? 'done' : i === idx ? 'now' : '');
      return el('li', { class: cls }, el('span', { class: 'dot' }), s[1]);
    }));
    box.appendChild(steps);
    var pct = Math.round(((r.progress || 0) * 100));
    if (r.state === 'capturing' || r.state === 'rendering') {
      box.appendChild(el('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i', { style: 'width:' + pct + '%' })));
      box.appendChild(el('p', { class: 'muted', text: (r.step || 'Working') + ' · ' + pct + '%' }));
    }
    if (r.state === 'queued') {
      var cap = state.caps && state.caps.render;
      box.appendChild(el('p', { class: 'muted' }, cap && cap.mode === 'webhook'
        ? 'Waiting for the render worker. It was told about this job; if nothing starts within a minute, check it is running.'
        : ['Waiting for a render worker. Start one with ', el('code', { text: 'npm run worker' }), ' in the ', el('code', { text: 'remotion' }), ' folder (see docs/tiktok-siteflip-setup.md).']));
    }
    if (failed) box.appendChild(el('p', { class: 'warn', text: 'Render failed: ' + (r.error || 'unknown error') }));
    return box;
  }

  function renderTracker() {
    var old = $('#tracker');
    if (old && state.tab === 'publish') old.parentNode.replaceChild(trackerView(), old);
  }

  function viewPublish() {
    var c = state.campaign;
    var f = publishForm();
    var caps = state.caps || {};
    var wrap = el('div', { class: 'publish-grid' });

    // Left: the player and the render tracker
    var phone = el('div', { class: 'phone' });
    var video = safeUrl(c.video_url, true);
    if (video) {
      phone.appendChild(el('video', { src: video, controls: true, playsinline: true, preload: 'metadata', 'aria-label': 'Episode preview' }));
    } else {
      phone.appendChild(el('div', { class: 'phone-empty' }, el('div', { class: 'big', text: c.status === 'rendering' ? '⏳' : '🎬' }), el('p', { text: c.status === 'rendering' ? 'Rendering…' : 'No video yet' })));
    }
    var left = el('div', { class: 'card glass' },
      el('h2', { text: 'Video preview' }),
      el('div', { class: 'phone-wrap' }, phone),
      video ? el('p', null, el('a', { class: 'btn small ghost', href: video, download: 'episode.mp4', target: '_blank', rel: 'noopener noreferrer', text: '⬇ Download MP4' })) : null,
      el('h3', { text: 'Render status' }),
      trackerView(),
      (c.status === 'failed' || c.status === 'rendering' || c.status === 'ready_to_post') && state.script ? el('div', { class: 'actions' },
        el('button', { class: 'btn small', disabled: state.busy.render, text: '↻ Re-queue render', onclick: function () { queueRender(true); } })) : null);

    // Right: caption + publish
    var caption = bound('textarea', { rows: '4', maxlength: '150', 'aria-label': 'TikTok caption' }, f, 'caption');
    var capCount = el('span', { class: 'counter' });
    function updateCap() { capCount.textContent = caption.value.length + ' / 150'; }
    caption.addEventListener('input', updateCap);
    updateCap();
    var tags = (state.script && state.script.tags) || { tiktok: [], instagram: [] };
    var canPublish = !!video && !state.busy.publish && c.status !== 'rendering';
    var tiktokReady = caps.tiktok ? caps.tiktok.ready : true;

    var right = el('div', { class: 'card glass' },
      el('h2', { text: 'Caption & publish' }),
      el('div', { class: 'field' }, el('div', { class: 'beat-head' }, el('span', { class: 'field-label', text: 'Caption' }), capCount), caption),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Hashtags' }), bound('input', { type: 'text', placeholder: 'austin austinplumbers webdesign' }, f, 'hashtags'),
        el('span', { class: 'hint', text: 'Location and niche tags are always included.' })),
      el('div', { class: 'field' }, el('span', { class: 'field-label', text: 'Auto-tagged businesses' }),
        el('div', { class: 'socials' },
          (tags.tiktok || []).map(function (h) { return chip(h + ' · TikTok', 'cyan'); }),
          (tags.instagram || []).map(function (h) { return chip(h + ' · Instagram', 'purple'); }),
          !(tags.tiktok || []).length && !(tags.instagram || []).length ? el('span', { class: 'muted', text: 'No handles found for these businesses.' }) : null),
        el('span', { class: 'hint', text: 'TikTok handles are tagged on TikTok, Instagram handles on the Reel.' })),
      el('div', { class: 'toggles' },
        toggle('Also post as an Instagram Reel', f, 'instagram', caps.instagram && !caps.instagram.ready ? 'Not connected: ' + caps.instagram.missing.join(', ') : ''),
        toggle('Also post to X (link to the video)', f, 'x', caps.x && !caps.x.ready ? 'Not connected: ' + caps.x.missing.join(', ') : '')),
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary big', disabled: !canPublish, text: state.busy.publish ? 'Publishing…' : '🚀 Publish to TikTok', onclick: publish }),
        state.progress && state.busy.publish ? el('span', { class: 'progress', text: state.progress }) : null),
      !video ? el('p', { class: 'muted', text: 'Publishing unlocks once the video is rendered.' }) : null,
      video && !tiktokReady ? el('p', { class: 'warn' }, 'TikTok is not connected — add ', el('code', { text: caps.tiktok.missing.join(', ') }), '. Until then, download the MP4 and post it by hand.') : null,
      publishResultView(),
      el('hr'),
      el('div', { class: 'field' }, el('span', { class: 'field-label', text: 'Live TikTok link' }),
        el('div', { class: 'inline' },
          bound('input', { type: 'url', placeholder: 'https://www.tiktok.com/@you/video/…', 'aria-label': 'Live TikTok post link' }, f, 'postUrl'),
          el('button', { class: 'btn', disabled: state.busy.posturl, text: 'Save link', onclick: recordPostUrl })),
        el('span', { class: 'hint', text: 'TikTok does not hand back the post link. Paste it once the video is live and every DM will carry it.' })));

    wrap.appendChild(left);
    wrap.appendChild(right);
    return wrap;
  }

  function toggle(label, obj, key, warnText) {
    var box = el('input', { type: 'checkbox', checked: !!obj[key] });
    box.addEventListener('change', function () { obj[key] = box.checked; });
    return el('label', { class: 'toggle' }, box, el('span', { text: label }), warnText ? el('em', { class: 'hint', text: warnText }) : null);
  }

  function publishResultView() {
    var r = state.publishResult || (state.campaign && state.campaign.script_json && state.campaign.script_json.publish && { results: state.campaign.script_json.publish.results });
    if (!r || !r.results || !Object.keys(r.results).length) return null;
    var names = { tiktok: 'TikTok', instagram: 'Instagram', x: 'X' };
    return el('ul', { class: 'results' }, Object.keys(r.results).map(function (k) {
      var x = r.results[k];
      var label = x.success ? (x.status === 'publishing' ? 'Accepted — TikTok is processing it' : 'Published') : (x.status === 'not_connected' ? 'Not connected' : 'Failed');
      var url = safeUrl(x.url, true);
      return el('li', null, el('strong', { text: names[k] || k }), chip(label, x.success ? 'green' : (x.status === 'not_connected' ? 'amber' : 'red')),
        url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'Open ↗' }) : null,
        !x.success && x.error ? el('div', { class: 'hint', text: x.error }) : null);
    }));
  }

  /* ── 4. DM queue ──────────────────────────────────────────────────── */

  function viewDms() {
    var c = state.campaign;
    var wrap = el('div', { class: 'card glass' });
    wrap.appendChild(el('div', { class: 'card-head' }, el('div', null,
      el('h2', { text: 'Zero-pitch DM queue' }),
      el('p', { class: 'muted', text: 'Send each business a heads-up that they were featured. No pitch, no price — just the link.' }))));
    if (!state.targets.length) {
      wrap.appendChild(el('p', { class: 'muted', text: 'Audit an episode first — the featured businesses appear here.' }));
      return wrap;
    }
    var url = c.tiktok_post_url;
    wrap.appendChild(url
      ? el('p', { class: 'ok-line' }, '✓ DMs carry your live post: ', el('a', { href: safeUrl(url, true), target: '_blank', rel: 'noopener noreferrer', text: url }))
      : el('p', { class: 'warn' }, 'No live post link yet — the DMs below still show {post_url}. Publish the video, then paste its link in step 3.'));

    wrap.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table dm' },
      el('thead', null, el('tr', null, ['#', 'Business', 'Message', 'Reach them', 'Status'].map(function (h) { return el('th', { text: h }); }))),
      el('tbody', null, state.targets.map(function (t) {
        var msg = fillDm(t.dm_message, url);
        var ig = t.instagram_handle ? 'https://ig.me/m/' + encodeURIComponent(t.instagram_handle) : '';
        var fb = safeUrl(t.facebook_url);
        var tt = t.tiktok_handle ? 'https://www.tiktok.com/@' + encodeURIComponent(t.tiktok_handle) : '';
        var links = [];
        if (ig) links.push(el('a', { class: 'btn small ghost', href: ig, target: '_blank', rel: 'noopener noreferrer', text: 'Instagram DM' }));
        if (fb) links.push(el('a', { class: 'btn small ghost', href: fb, target: '_blank', rel: 'noopener noreferrer', text: 'Facebook' }));
        if (tt) links.push(el('a', { class: 'btn small ghost', href: tt, target: '_blank', rel: 'noopener noreferrer', text: 'TikTok profile' }));
        return el('tr', { class: 'dm-' + t.dm_status },
          el('td', null, el('span', { class: 'rank-dot', text: String(t.rank) })),
          el('td', null, el('strong', { text: t.business_name }), el('div', { class: 'hint', text: hostOf(t.website_url) })),
          el('td', { class: 'dm-msg' }, el('div', { class: 'dm-text', text: msg }), el('button', { class: 'btn small', text: '📋 Copy DM', onclick: function () { copyDm(t); } })),
          el('td', { class: 'dm-links' }, links.length ? links : el('span', { class: 'muted', text: 'No social account found' })),
          el('td', null, dmStatusControl(t)));
      })))));
    return wrap;
  }

  function dmStatusControl(t) {
    var wrap = el('div', { class: 'dm-status' });
    var select = el('select', { 'aria-label': 'DM status for ' + t.business_name, onchange: function (e) { setDmStatus(t, e.target.value); } },
      DM_ORDER.map(function (s) { return el('option', { value: s, text: DM_LABEL[s], selected: t.dm_status === s }); }));
    wrap.appendChild(chip(DM_LABEL[t.dm_status] || t.dm_status, t.dm_status === 'sent' ? 'green' : t.dm_status === 'copied' ? 'cyan' : 'muted'));
    wrap.appendChild(select);
    if (t.dm_status !== 'sent') wrap.appendChild(el('button', { class: 'btn small primary', text: 'Mark sent', onclick: function () { setDmStatus(t, 'sent'); } }));
    return wrap;
  }

  /* ───────────────────────────── boot ───────────────────────────── */

  function boot() {
    render();
    whenSupabaseReady().then(function () {
      return Promise.all([loadCaps(), loadCampaigns()]);
    }).then(function () {
      var params = new URLSearchParams(location.search);
      var id = params.get('episode');
      if (id) return openCampaign(id);
      render();
    }).catch(function (e) {
      toast('error', 'The studio could not start: ' + (e && e.message ? e.message : e));
    });
  }

  // Exposed for the test harness and for debugging in the console.
  window.SiteFlip = { state: state, safeUrl: safeUrl, fillDm: fillDm, words: words, BEATS: BEATS };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
