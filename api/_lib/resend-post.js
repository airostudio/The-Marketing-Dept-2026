/**
 * api/_lib/resend-post.js — one email to Resend, waiting out its rate limit.
 *
 * Resend refuses requests over its per-second limit with a 429 and does not
 * send them. A bulk send that did not try again silently dropped those people.
 */
'use strict';

const MAX_TRIES = 4;
const MAX_WAIT_MS = 2000;

async function postToResend(apiKey, payload, { fetchImpl = fetch, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status !== 429 || attempt >= MAX_TRIES) return res;
    const seconds = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
    await sleep(Math.min(MAX_WAIT_MS, seconds > 0 ? seconds * 1000 : 1000));
  }
}

module.exports = { postToResend, MAX_TRIES };
