/**
 * api/tiktok-makeover/status.js — TikTok SiteFlip: what is connected and what
 * is not.
 *
 * GET /api/tiktok-makeover/status
 *   → { ok, capabilities: { discovery, audit, script, voiceover, storage, render,
 *       tiktok, instagram, x }, ready: boolean }
 *
 * Each capability is { ready, missing[], fallback?, … }. Only variable NAMES and
 * true/false come back — never a value — so the studio can say "add
 * ELEVENLABS_API_KEY to get a voiceover" instead of failing at the end of a
 * render. A capability that is not ready always has a fallback or says there
 * is none.
 *
 * Header: Authorization: Bearer <Supabase access token>
 */

'use strict';

const { withFailureReporting } = require('../_lib/report-failure.js');
const { guard, capabilityReport } = require('../_lib/tiktok-makeover/shared.js');

module.exports = withFailureReporting('api/tiktok-makeover/status', async function handler(req, res) {
  const auth = await guard(req, res, { name: 'tiktok-makeover-status', max: 30, method: 'GET' });
  if (!auth) return;

  const capabilities = capabilityReport();
  // The episode can be made end to end with only storage; everything else has a fallback.
  return res.json({ ok: true, capabilities, ready: capabilities.storage.ready });
});
