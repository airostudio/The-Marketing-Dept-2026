/**
 * api/_lib/tiktok-makeover/script.js — the 60-second episode script.
 *
 * Five beats on a fixed timeline (the video is composed to these exact
 * seconds, and each beat is voiced separately so the audio cannot drift off
 * its picture):
 *
 *   0:00–0:04  Hook   "Fixing the worst [niche] websites in [city]"
 *   0:04–0:20  Site 1 roast + Webese.ai reveal
 *   0:20–0:36  Site 2 roast + Webese.ai reveal
 *   0:36–0:52  Site 3 roast + Webese.ai reveal
 *   0:52–1:00  CTA    "Comment your city + niche for tomorrow's episode"
 *
 * Claude writes the words; this module decides what is allowed to reach the
 * video. Whatever the model returns is forced back onto the timeline — all
 * five beats, in order, each within its spoken-word budget, the hook naming
 * the niche and city, the CTA asking for a comment — so a model that rambles
 * or skips a beat cannot produce a video that runs over 60 seconds.
 *
 * With no ANTHROPIC_API_KEY a deterministic template script is built from the
 * audit numbers instead, and the result says so (source: 'template').
 *
 * script_json shape (stored on tiktok_makeover_campaigns):
 *   {
 *     version: 1, source: 'claude'|'template', city, niche,
 *     beats: [{ id, label, start, end, voiceover, on_screen, callouts[], target_rank?, audio_url?, audio_hash? }],
 *     caption, hashtags[], tags: { tiktok[], instagram[] },
 *     voice?: { provider, voice_id },
 *     render?: { state, … }, publish?: { … }
 *   }
 */

'use strict';

const { callClaudeForJSON, asUntrustedContent, UNTRUSTED_CONTENT_RULE } = require('../nancy-claude.js');
const { BEATS, cleanText } = require('./shared.js');

const SCRIPT_VERSION = 1;
const MAX_CALLOUT_CHARS = 28;
const MAX_CALLOUTS = 3;

function wordsOf(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean);
}

/** Cut text to at most `max` words, ending on a full stop rather than mid-clause. */
function clampWords(text, max) {
  const words = wordsOf(text);
  if (words.length <= max) return words.join(' ');
  const cut = words.slice(0, max).join(' ').replace(/[\s,;:\-–—]+$/, '');
  return /[.!?]$/.test(cut) ? cut : `${cut}.`;
}

function tagify(raw) {
  return String(raw || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
}

/**
 * Location + niche hashtags, always present whatever the model wrote. These
 * are what make the episode findable by the city it is about.
 */
function locationHashtags(city, niche) {
  const c = tagify(city);
  const n = tagify(niche);
  return [c, c && n ? `${c}${n}` : '', n, c ? `${c}business` : '', c ? `${c}smallbusiness` : ''].filter(Boolean);
}

const BASE_HASHTAGS = ['webdesign', 'websitemakeover', 'smallbusiness', 'beforeandafter', 'fyp'];

function cleanHashtags(list, city, niche) {
  const out = [];
  const add = (h) => {
    const t = tagify(String(h || '').replace(/^#+/, ''));
    if (t && t.length <= 30 && !out.includes(t)) out.push(t);
  };
  locationHashtags(city, niche).forEach(add);
  (Array.isArray(list) ? list : []).forEach(add);
  BASE_HASHTAGS.forEach(add);
  return out.slice(0, 12);
}

/** Handles to tag, per platform. A TikTok handle only resolves on TikTok; an Instagram one only on Instagram. */
function collectTags(targets) {
  const tiktok = [];
  const instagram = [];
  for (const t of targets) {
    if (t.tiktok_handle && !tiktok.includes(`@${t.tiktok_handle}`)) tiktok.push(`@${t.tiktok_handle}`);
    if (t.instagram_handle && !instagram.includes(`@${t.instagram_handle}`)) instagram.push(`@${t.instagram_handle}`);
  }
  return { tiktok, instagram };
}

function secondsLabel(ms) {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

function calloutsFromIssues(target) {
  return (target.mobile_issues || []).slice(0, MAX_CALLOUTS).map(i => cleanText(i.label, MAX_CALLOUT_CHARS));
}

/** The words spoken for one site when no model wrote them. */
function templateSiteVoiceover(target, position) {
  const issues = (target.mobile_issues || []).slice(0, 2).map(i => String(i.label || '').replace(/[.!]+$/, ''));
  const problem = issues.length ? `${issues.join('. ')}.` : 'Nothing about it works on a phone.';
  const load = target.load_time_ms ? ` It takes ${secondsLabel(target.load_time_ms)} seconds to load.` : '';
  return `Number ${position}: ${target.business_name}. ${problem}${load} Watch this. Webese.ai rebuilt it.`;
}

function templateScript(ctx) {
  const { city, niche, targets } = ctx;
  const beats = BEATS.map((b) => {
    if (b.id === 'hook') {
      return { id: b.id, voiceover: `Fixing the worst ${niche} websites in ${city}.`, on_screen: `WORST ${niche.toUpperCase()} SITES IN ${city.toUpperCase()}`, callouts: [] };
    }
    if (b.id === 'cta') {
      return { id: b.id, voiceover: 'Comment your city and niche for tomorrow\'s episode.', on_screen: 'COMMENT YOUR CITY + NICHE', callouts: [] };
    }
    const pos = Number(b.id.replace('site', ''));
    const t = targets[pos - 1];
    return {
      id: b.id,
      voiceover: t ? templateSiteVoiceover(t, pos) : '',
      on_screen: t ? t.business_name.toUpperCase() : '',
      callouts: t ? calloutsFromIssues(t) : [],
    };
  });
  return {
    beats,
    caption: `We rebuilt the 3 worst ${niche} websites in ${city}. Which one hurts the most? 👀`,
    hashtags: [],
  };
}

const SCRIPT_TOOL = {
  name: 'write_makeover_script',
  description: 'Return the finished 60-second TikTok script, caption and hashtags for this website-makeover episode.',
  input_schema: {
    type: 'object',
    required: ['beats', 'caption', 'hashtags'],
    properties: {
      beats: {
        type: 'array',
        description: 'Exactly five beats, in order: hook, site1, site2, site3, cta.',
        items: {
          type: 'object',
          required: ['id', 'voiceover', 'on_screen', 'callouts'],
          properties: {
            id: { type: 'string', enum: BEATS.map(b => b.id) },
            voiceover: { type: 'string', description: 'The exact words spoken. Conversational, punchy, no stage directions.' },
            on_screen: { type: 'string', description: 'The big kinetic headline for this beat, 6 words or fewer, plain text.' },
            callouts: {
              type: 'array',
              description: 'For site beats: 2-3 red roast stickers, each 4 words or fewer, taken from the real audit data. Empty for hook and cta.',
              items: { type: 'string' },
            },
          },
        },
      },
      caption: { type: 'string', description: 'TikTok caption, 150 characters or fewer, no hashtags in it.' },
      hashtags: { type: 'array', items: { type: 'string' }, description: '5-8 hashtags without the # sign.' },
    },
  },
};

function buildPrompt(ctx) {
  const { city, niche, targets } = ctx;
  const budget = BEATS.map(b => `- ${b.id} (${b.start}s–${b.end}s): at most ${b.maxWords} spoken words`).join('\n');
  const audit = targets.map((t, i) => ({
    position: i + 1,
    business_name: t.business_name,
    website: t.website_url,
    audit_score_out_of_100: t.audit_score,
    mobile_load_seconds: Number(secondsLabel(t.load_time_ms)),
    problems: (t.mobile_issues || []).map(x => x.label),
  }));

  const system =
    'You write viral 60-second TikTok scripts for a series called "Fixing the worst [niche] websites in [city]". ' +
    'Each episode roasts three real local business websites using their actual audit numbers, then reveals the ' +
    'Webese.ai redesign of each. Tone: fast, funny, a little savage about the WEBSITE, never about the owner or the ' +
    'business itself. Never invent a problem that is not in the audit data. Never claim the redesign fixes a specific ' +
    'number you were not given. No pitching, no prices, no calls to hire anyone. ' + UNTRUSTED_CONTENT_RULE;

  const user =
    `Episode: the worst ${niche} websites in ${city}.\n\n` +
    `Timeline and spoken-word budget (the video is cut to these seconds, so stay inside the budget):\n${budget}\n\n` +
    'Beat rules:\n' +
    `- hook: must say "Fixing the worst ${niche} websites in ${city}".\n` +
    '- site1/site2/site3: roast the site using its real numbers (load time, score, named problems), then reveal the Webese.ai redesign in the last sentence. Name the business.\n' +
    '- cta: must ask viewers to comment their city and niche for tomorrow\'s episode.\n' +
    '- callouts are short red stickers, 4 words or fewer, taken from the audit problems.\n\n' +
    'Audit data (JSON, worst site first):\n' +
    asUntrustedContent(JSON.stringify(audit, null, 2), 'website audit results');

  return { system, user };
}

/**
 * Force a model (or template) draft onto the timeline.
 *
 * @param {object} draft  { beats, caption, hashtags } in any state
 * @param {{city:string, niche:string, targets:Array<object>}} ctx
 * @returns {{script: object, warnings: string[]}}
 */
function normaliseScript(draft, ctx, source = 'claude') {
  const { city, niche, targets } = ctx;
  const fallback = templateScript(ctx);
  const warnings = [];
  const given = new Map((Array.isArray(draft && draft.beats) ? draft.beats : []).map(b => [b && b.id, b]));

  const beats = BEATS.map((slot) => {
    const have = given.get(slot.id) || {};
    const fb = fallback.beats.find(b => b.id === slot.id);
    let voiceover = cleanText(have.voiceover, 600);
    if (!voiceover) {
      voiceover = fb.voiceover;
      if (source === 'claude') warnings.push(`The model left the ${slot.label} beat empty, so a template line was used.`);
    }

    if (slot.id === 'hook' && !(new RegExp(city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(voiceover) &&
        new RegExp(niche.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(voiceover))) {
      voiceover = fb.voiceover;
      warnings.push('The hook did not name the niche and city, so the standard hook was used.');
    }
    if (slot.id === 'cta' && !/comment/i.test(voiceover)) {
      voiceover = fb.voiceover;
      warnings.push('The call to action did not ask for a comment, so the standard one was used.');
    }

    const clamped = clampWords(voiceover, slot.maxWords);
    if (clamped !== voiceover) warnings.push(`The ${slot.label} beat was ${wordsOf(voiceover).length} words; cut to ${slot.maxWords} so it fits its ${slot.end - slot.start} seconds.`);

    const isSite = slot.id.startsWith('site');
    let callouts = Array.isArray(have.callouts) ? have.callouts.map(c => cleanText(c, MAX_CALLOUT_CHARS)).filter(Boolean).slice(0, MAX_CALLOUTS) : [];
    if (isSite && !callouts.length) callouts = fb.callouts;

    const beat = {
      id: slot.id,
      label: slot.label,
      start: slot.start,
      end: slot.end,
      voiceover: clamped,
      on_screen: cleanText(have.on_screen, 60) || fb.on_screen,
      callouts: isSite ? callouts : [],
    };
    if (isSite) beat.target_rank = Number(slot.id.replace('site', ''));
    return beat;
  });

  const script = {
    version: SCRIPT_VERSION,
    source,
    city,
    niche,
    beats,
    caption: cleanText(draft && draft.caption, 150) || fallback.caption,
    hashtags: cleanHashtags(draft && draft.hashtags, city, niche),
    tags: collectTags(targets),
  };
  return { script, warnings };
}

/**
 * Write the script: Claude if configured, otherwise the template.
 *
 * @param {{city:string, niche:string, targets:Array<object>}} ctx
 * @param {object} [deps]  injected for tests: callClaude
 * @returns {Promise<{script: object, source: string, warnings: string[], claude_error?: string}>}
 */
async function writeScript(ctx, deps = {}) {
  if (!process.env.ANTHROPIC_API_KEY) {
    const { script, warnings } = normaliseScript(templateScript(ctx), ctx, 'template');
    return { script, source: 'template', warnings, missing_env: ['ANTHROPIC_API_KEY'] };
  }

  const call = deps.callClaude || callClaudeForJSON;
  const { system, user } = buildPrompt(ctx);
  let result;
  try {
    result = await call({ system, user, tool: SCRIPT_TOOL, maxTokens: 2500, timeoutMs: 50000 });
  } catch (e) {
    result = { success: false, error: e && e.message ? e.message : 'the model call failed' };
  }

  if (!result || !result.success) {
    // The key is set but the call failed: say so rather than quietly handing
    // back a template as if it were the model's work.
    const { script, warnings } = normaliseScript(templateScript(ctx), ctx, 'template');
    return { script, source: 'template', warnings, claude_error: result && result.error };
  }
  const { script, warnings } = normaliseScript(result.data, ctx, 'claude');
  return { script, source: 'claude', warnings };
}

module.exports = {
  writeScript, normaliseScript, templateScript, buildPrompt, clampWords, cleanHashtags, locationHashtags, collectTags,
  SCRIPT_TOOL, SCRIPT_VERSION,
};
