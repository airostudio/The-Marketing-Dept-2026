/**
 * api/publish-social-post.js — Publish-adapter architecture (Phase H)
 *
 * POST {
 *   platform:   string,           // 'LinkedIn' | 'LinkedIn (Personal)' | 'Facebook' | 'Meta/Facebook' | 'Twitter/X' | 'Instagram' | 'TikTok' | ...
 *   headline?:  string,
 *   body:       string,           // the actual post copy to publish
 *   cta?:       string,
 *   hashtags?:  string[],
 *   imageUrl?:  string,           // data URI or hosted URL of a rendered creative
 *   videoUrl?:  string,           // public https URL of a finished video (TikTok video, Instagram Reel, link on X)
 * }
 *
 * Returns: {
 *   success: boolean,
 *   status:  'published' | 'not_connected' | 'not_supported' | 'failed',
 *   platformPostId?: string,
 *   url?:            string,
 *   error?:          string,
 * }
 *
 * This is the one clean seam every platform's publish call goes through.
 * Facebook, LinkedIn, X, Instagram, and TikTok all have real, working
 * adapter code — every one of them still honestly reports 'not_connected'
 * today because no platform app has been registered/approved yet. That's
 * the standing state of the product until a developer app + OAuth flow
 * exists for each platform; nothing here is a stub waiting to be written,
 * it's real code waiting for credentials. Instagram and TikTok additionally
 * require a real hosted imageUrl (not a data: URI) — see
 * api/render-social-image.js's optional Supabase Storage upload. The point
 * of building this now, per the standing security rule for this project, is
 * that:
 *
 *   ALL API keys/tokens live exclusively in Vercel environment variables.
 *   Nothing credential-related is ever stored or referenced client-side.
 *
 * So the client only ever sends post *content* here — never a token, never
 * a page/account id. When real OAuth credentials are added to Vercel later,
 * publishing goes live with zero client-side changes and no architecture
 * rework: just fill in the env vars this file already reads.
 */

'use strict';

const { requireUser } = require('./_lib/require-user.js');
const { withFailureReporting } = require('./_lib/report-failure.js');

function missingEnvResult(varNames) {
  return {
    success: false,
    status: 'not_connected',
    error: `Not connected — missing Vercel env var(s): ${varNames.join(', ')}. Configure the platform's developer app and add these to publish for real.`,
  };
}

// ── Meta / Facebook Page feed post ──────────────────────────────────────────
async function publishFacebook(post) {
  const pageId = process.env.META_PAGE_ID;
  const accessToken = process.env.META_PAGE_ACCESS_TOKEN;
  if (!pageId || !accessToken) return missingEnvResult(['META_PAGE_ID', 'META_PAGE_ACCESS_TOKEN']);

  const message = composeMessage(post);
  const res = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(pageId)}/feed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, access_token: accessToken }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, status: 'failed', error: data.error?.message || `Facebook API error ${res.status}` };

  return { success: true, status: 'published', platformPostId: data.id, url: data.id ? `https://facebook.com/${data.id}` : undefined };
}

// LinkedIn's own URN shapes — anything else is not something the UGC Posts
// API will accept as `author`. A personal profile share uses urn:li:person:
// with an opaque alphanumeric member id, not the numeric id an organization
// URN carries.
const LINKEDIN_ORG_URN_RE = /^urn:li:organization:\d+$/;
const LINKEDIN_PERSON_URN_RE = /^urn:li:person:[\w-]+$/;

/**
 * LinkedIn's "Data Processing Exception ... [/author]" error is its generic
 * catch-all for "the author field could not be resolved to something this
 * token may post as" — it fires for a handful of different real causes and
 * gives no hint which one, so this names each of them explicitly instead of
 * leaving the customer to guess from LinkedIn's one opaque sentence.
 *
 * @param {'organization'|'person'} authorType
 */
function describeLinkedInFailure(upstreamMessage, authorUrnRaw, authorType) {
  if (!/\[\/author\]/.test(upstreamMessage || '')) return upstreamMessage;

  const trimmed = String(authorUrnRaw || '').trim();
  const isOrg = authorType === 'organization';
  const envVar = isOrg ? 'LINKEDIN_ORGANIZATION_URN' : 'LINKEDIN_PERSON_URN';
  const shape = isOrg ? 'urn:li:organization:<numeric id>' : 'urn:li:person:<member id>';
  const re = isOrg ? LINKEDIN_ORG_URN_RE : LINKEDIN_PERSON_URN_RE;

  if (!re.test(trimmed)) {
    return `${upstreamMessage} — ${envVar} is set to "${authorUrnRaw}", which is not a valid ${authorType} URN. ` +
      `It must be exactly "${shape}", no quotes, extra text, or stray whitespace/newlines from copy-pasting.`;
  }
  const scope = isOrg ? 'w_organization_social' : 'w_member_social';
  const grantedTo = isOrg ? 'the Company Page' : 'this specific member';
  return `${upstreamMessage} — ${envVar} ("${trimmed}") is correctly formatted, so this usually means either: ` +
    `(1) that id is not one LinkedIn recognises as ${grantedTo}, or (2) the token was not granted the ` +
    `${scope} scope needed to post as ${authorType === 'organization' ? 'an organization' : 'this member'}. ` +
    'Re-run the OAuth authorization with the right scope if needed.';
}

/**
 * Shared UGC Posts call — LinkedIn's org-page and personal-profile shares are
 * the exact same API shape, differing only in which `author` URN/token pair
 * is used and which scope that token needs (w_organization_social vs.
 * w_member_social).
 */
async function postLinkedInUgc(post, { accessToken, authorUrnRaw, authorType }) {
  // Trimmed before it ever reaches LinkedIn — a trailing newline/space from
  // copy-pasting the env var value is exactly the kind of thing that reads
  // as a syntactically-present URN here but fails LinkedIn's own field
  // validation with no useful detail on which character was the problem.
  const authorUrn = authorUrnRaw.trim();

  const message = composeMessage(post);
  const body = {
    author: authorUrn,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': {
        shareCommentary: { text: message },
        shareMediaCategory: 'NONE',
      },
    },
    visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
  };

  const res = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const upstreamMessage = data.message || `LinkedIn API error ${res.status}`;
    return { success: false, status: 'failed', error: describeLinkedInFailure(upstreamMessage, authorUrnRaw, authorType) };
  }

  const postId = res.headers.get('x-restli-id') || data.id;
  return { success: true, status: 'published', platformPostId: postId, url: postId ? `https://www.linkedin.com/feed/update/${postId}` : undefined };
}

// ── LinkedIn UGC Post — Company Page share ──────────────────────────────────
async function publishLinkedIn(post) {
  const accessToken = process.env.LINKEDIN_ACCESS_TOKEN;
  const orgUrnRaw = process.env.LINKEDIN_ORGANIZATION_URN; // e.g. "urn:li:organization:12345678"
  if (!accessToken || !orgUrnRaw) return missingEnvResult(['LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_ORGANIZATION_URN']);
  return postLinkedInUgc(post, { accessToken, authorUrnRaw: orgUrnRaw, authorType: 'organization' });
}

// ── LinkedIn UGC Post — personal profile share ──────────────────────────────
// A separate token/URN pair, not a mode switch on the org one: LinkedIn issues
// the org token to whichever member authorized the app, but that token can
// only post as the org — posting as that member's own profile needs a token
// authorized with w_member_social and that member's own urn:li:person: id.
// This is exactly what a real pain-amplification campaign needs (see
// VERCEL_SETUP.md's "Post from your personal profile as well as the company
// page" note) — the founder posts the pain/recognition content personally,
// the company page carries the product/credibility angle.
async function publishLinkedInPersonal(post) {
  const accessToken = process.env.LINKEDIN_PERSON_ACCESS_TOKEN;
  const personUrnRaw = process.env.LINKEDIN_PERSON_URN; // e.g. "urn:li:person:AbCdEfGhIj"
  if (!accessToken || !personUrnRaw) return missingEnvResult(['LINKEDIN_PERSON_ACCESS_TOKEN', 'LINKEDIN_PERSON_URN']);
  return postLinkedInUgc(post, { accessToken, authorUrnRaw: personUrnRaw, authorType: 'person' });
}

// ── X (Twitter) v2 tweet creation ────────────────────────────────────────────
// With a videoUrl the tweet carries the video's public link rather than an
// uploaded copy: X's video upload is a separate chunked media API, and a link
// to the hosted MP4 is what this adapter can honestly deliver today. The link
// is kept whole — the text is cut to leave room for it, never the other way.
const X_LINK_RESERVE = 24; // t.co wraps any URL to 23 characters, plus the newline
async function publishTwitter(post) {
  const accessToken = process.env.TWITTER_USER_ACCESS_TOKEN;
  if (!accessToken) return missingEnvResult(['TWITTER_USER_ACCESS_TOKEN']);

  const message = post.videoUrl
    ? `${composeMessage(post).slice(0, 280 - X_LINK_RESERVE).trim()}\n${post.videoUrl}`
    : composeMessage(post).slice(0, 280);
  const res = await fetch('https://api.twitter.com/2/tweets', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: message }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, status: 'failed', error: data.detail || data.title || `X API error ${res.status}` };

  const id = data.data?.id;
  return { success: true, status: 'published', platformPostId: id, url: id ? `https://x.com/i/web/status/${id}` : undefined };
}

// ── Instagram — two-step Graph API media flow ───────────────────────────────
// Instagram's publish API is genuinely a different shape from Facebook's: it
// requires a hosted image (no data: URIs — Meta's servers fetch the URL
// themselves) and a create-container-then-publish sequence rather than one
// call. Both steps are real here; the only thing standing between this and
// a live post is a Business/Creator Instagram account tied to a reviewed
// Meta app, an IG_USER_ID, and an access token with instagram_content_publish.
async function publishInstagram(post) {
  const igUserId = process.env.INSTAGRAM_USER_ID;
  const accessToken = process.env.INSTAGRAM_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN;
  if (!igUserId || !accessToken) return missingEnvResult(['INSTAGRAM_USER_ID', 'INSTAGRAM_ACCESS_TOKEN (or META_PAGE_ACCESS_TOKEN)']);
  if (post.videoUrl) return publishInstagramReel(post, igUserId, accessToken);
  if (!post.imageUrl || post.imageUrl.startsWith('data:')) {
    return { success: false, status: 'failed', error: 'Instagram requires a real hosted image URL — a data: URI cannot be fetched by Meta\'s servers. Render the creative with SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY configured so it gets a hostedUrl.' };
  }

  const caption = composeMessage(post);

  const createRes = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(igUserId)}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: post.imageUrl, caption, access_token: accessToken }),
    signal: AbortSignal.timeout(20000),
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createData.id) {
    return { success: false, status: 'failed', error: createData.error?.message || `Instagram media container error ${createRes.status}` };
  }

  const publishRes = await fetch(`https://graph.facebook.com/v19.0/${encodeURIComponent(igUserId)}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: createData.id, access_token: accessToken }),
    signal: AbortSignal.timeout(20000),
  });
  const publishData = await publishRes.json().catch(() => ({}));
  if (!publishRes.ok || !publishData.id) {
    return { success: false, status: 'failed', error: publishData.error?.message || `Instagram publish error ${publishRes.status}` };
  }

  // Best-effort permalink lookup — the numeric media id alone isn't a usable URL.
  let url;
  try {
    const permalinkRes = await fetch(`https://graph.facebook.com/v19.0/${publishData.id}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`, { signal: AbortSignal.timeout(10000) });
    const permalinkData = await permalinkRes.json().catch(() => ({}));
    url = permalinkData.permalink;
  } catch { /* non-fatal — the post is already live either way */ }

  return { success: true, status: 'published', platformPostId: publishData.id, url };
}

// ── Instagram Reel — container, wait for Meta to ingest the video, publish ───
// A Reel is the same two calls as a photo plus a wait in the middle: Meta
// fetches and transcodes the MP4 from our URL, and media_publish fails until
// the container reports FINISHED. IG_POLL is exported so a test can shorten it.
const IG_POLL = { intervalMs: 5000, maxMs: 90000 };

async function publishInstagramReel(post, igUserId, accessToken) {
  const base = `https://graph.facebook.com/v19.0/${encodeURIComponent(igUserId)}`;
  const createRes = await fetch(`${base}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ media_type: 'REELS', video_url: post.videoUrl, caption: composeMessage(post).slice(0, 2200), share_to_feed: true, access_token: accessToken }),
    signal: AbortSignal.timeout(20000),
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createData.id) {
    return { success: false, status: 'failed', error: createData.error?.message || `Instagram Reel container error ${createRes.status}` };
  }

  const deadline = Date.now() + IG_POLL.maxMs;
  let ready = false;
  while (Date.now() <= deadline) {
    const stRes = await fetch(`https://graph.facebook.com/v19.0/${createData.id}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`, { signal: AbortSignal.timeout(10000) });
    const st = await stRes.json().catch(() => ({}));
    if (st.status_code === 'FINISHED') { ready = true; break; }
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
      return { success: false, status: 'failed', error: `Instagram could not process the video (${st.status_code}). Check it is an H.264 MP4 at a public https URL.` };
    }
    await new Promise(r => setTimeout(r, IG_POLL.intervalMs));
  }
  if (!ready) return { success: false, status: 'failed', error: 'Instagram is still processing the video; try publishing again in a minute.' };

  const publishRes = await fetch(`${base}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: createData.id, access_token: accessToken }),
    signal: AbortSignal.timeout(20000),
  });
  const publishData = await publishRes.json().catch(() => ({}));
  if (!publishRes.ok || !publishData.id) {
    return { success: false, status: 'failed', error: publishData.error?.message || `Instagram Reel publish error ${publishRes.status}` };
  }
  let url;
  try {
    const pl = await fetch(`https://graph.facebook.com/v19.0/${publishData.id}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`, { signal: AbortSignal.timeout(10000) });
    url = (await pl.json().catch(() => ({}))).permalink;
  } catch { /* non-fatal — the Reel is already live */ }
  return { success: true, status: 'published', platformPostId: publishData.id, url };
}

// ── TikTok — Content Posting API, direct post (photo or video) ──────────────
// TikTok's Content Posting API only accepts media it can pull from a public
// URL (same constraint as Instagram), and the "init" call queues the post
// for async processing rather than publishing it inline — so a successful
// response here means "TikTok accepted it," not "it's live yet." Requires a
// TikTok app that has passed the Content Posting API's per-app review before
// any of this will actually authenticate. PULL_FROM_URL additionally needs the
// URL's domain (or prefix) verified in the TikTok developer portal.

/**
 * An access token TikTok will accept. TikTok access tokens last 24 hours, so a
 * deployment that is meant to keep posting sets TIKTOK_CLIENT_KEY,
 * TIKTOK_CLIENT_SECRET and TIKTOK_REFRESH_TOKEN (valid ~1 year) and a fresh
 * access token is fetched for each publish. A bare TIKTOK_ACCESS_TOKEN still
 * works, for as long as it lives.
 */
async function tiktokAccessToken() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  const refreshToken = process.env.TIKTOK_REFRESH_TOKEN;
  if (clientKey && clientSecret && refreshToken) {
    const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_key: clientKey, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) return { token: data.access_token };
    return { error: `TikTok token refresh failed: ${data.error_description || data.error || res.status}. Re-authorize the TikTok app and update TIKTOK_REFRESH_TOKEN.` };
  }
  if (process.env.TIKTOK_ACCESS_TOKEN) return { token: process.env.TIKTOK_ACCESS_TOKEN };
  return { missing: ['TIKTOK_ACCESS_TOKEN'] };
}

async function publishTikTok(post) {
  const auth = await tiktokAccessToken();
  if (auth.missing) return missingEnvResult(auth.missing);
  if (auth.error) return { success: false, status: 'failed', error: auth.error };
  const accessToken = auth.token;

  // Video: the whole caption is the post's title (up to 2,200 characters).
  if (post.videoUrl) {
    const res = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        post_info: {
          title: composeMessage(post).slice(0, 2200),
          // An app that has not passed TikTok's audit can only post privately:
          // set TIKTOK_PRIVACY_LEVEL=SELF_ONLY while testing.
          privacy_level: process.env.TIKTOK_PRIVACY_LEVEL || 'PUBLIC_TO_EVERYONE',
          disable_duet: false, disable_comment: false, disable_stitch: false,
          video_cover_timestamp_ms: 1000,
        },
        source_info: { source: 'PULL_FROM_URL', video_url: post.videoUrl },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
      return { success: false, status: 'failed', error: data.error?.message || `TikTok API error ${res.status}` };
    }
    return { success: true, status: 'publishing', platformPostId: data.data?.publish_id };
  }

  if (!post.imageUrl || post.imageUrl.startsWith('data:')) {
    return { success: false, status: 'failed', error: 'TikTok requires a real hosted image URL for a photo post (PULL_FROM_URL) — a data: URI cannot be fetched by TikTok. Render the creative with SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY configured so it gets a hostedUrl.' };
  }

  const title = (post.headline || post.body || '').slice(0, 90);
  const description = composeMessage(post).slice(0, 4000);

  const res = await fetch('https://open.tiktokapis.com/v2/post/publish/content/init/', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      post_info: { title, description, privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: false },
      source_info: { source: 'PULL_FROM_URL', photo_images: [post.imageUrl], photo_cover_index: 0 },
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
    }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
    return { success: false, status: 'failed', error: data.error?.message || `TikTok API error ${res.status}` };
  }

  // 'publishing', not 'published' — init only queues it; TikTok processes
  // async and there's no webhook here to confirm it went fully live.
  return { success: true, status: 'publishing', platformPostId: data.data?.publish_id };
}

// ── Ad-buying platforms and video-first channels this endpoint doesn't cover.
//    Honest "not yet built" rather than a silent no-op or a fabricated success.
function notSupported(platform, reason) {
  return async () => ({ success: false, status: 'not_supported', error: `${platform} publishing isn't built yet: ${reason}` });
}

const ADAPTERS = {
  'Facebook': publishFacebook,
  'Meta/Facebook': publishFacebook,
  'LinkedIn': publishLinkedIn,
  'LinkedIn (Personal)': publishLinkedInPersonal,
  'Twitter/X': publishTwitter,
  'Instagram': publishInstagram,
  'TikTok': publishTikTok,
  'Google Search': notSupported('Google Search ads', 'ad publishing goes through Google Ads API campaign structures, not a single post — out of scope for organic/social publish'),
  'Google Display': notSupported('Google Display ads', 'ad publishing goes through Google Ads API campaign structures, not a single post — out of scope for organic/social publish'),
  'YouTube': notSupported('YouTube', 'community posts require a video/channel context this endpoint does not have'),
};

function composeMessage(post) {
  let msg = post.body || post.headline || '';
  if (post.cta) msg += `\n\n${post.cta}`;
  if (post.hashtags && post.hashtags.length) msg += `\n\n${post.hashtags.map(h => `#${h}`).join(' ')}`;
  return msg.trim();
}

/**
 * Publish one post through its platform adapter. Shared by the HTTP handler
 * below and by api/cron-auto-publish.js (which requires this file directly
 * to reuse the exact same adapters rather than duplicating them).
 */
async function publishPost({ platform, headline = '', body = '', cta = '', hashtags = [], imageUrl = '', videoUrl = '' }) {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    return { success: false, status: 'not_supported', error: `No publish adapter for platform "${platform}".` };
  }
  try {
    return await adapter({ headline, body, cta, hashtags, imageUrl, videoUrl });
  } catch (err) {
    return { success: false, status: 'failed', error: err.message };
  }
}

module.exports = withFailureReporting('api/publish-social-post', async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Publishing puts content on the brand's own connected accounts, publicly
  // and instantly, using tokens this server holds. Unauthenticated, anyone who
  // found the URL could post whatever they liked under the customer's name.
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { platform, headline = '', body = '', cta = '', hashtags = [], imageUrl = '', videoUrl = '' } = req.body || {};
  if (!platform) return res.status(400).json({ error: 'platform is required' });
  if (!body && !headline) return res.status(400).json({ error: 'body or headline is required' });
  // The platforms fetch this themselves, so it has to be a real public link.
  if (videoUrl && !/^https:\/\//i.test(String(videoUrl))) return res.status(400).json({ error: 'videoUrl must be a public https URL' });

  const result = await publishPost({ platform, headline, body, cta, hashtags, imageUrl, videoUrl: videoUrl || '' });
  return res.json(result);
});

module.exports.publishPost = publishPost;
module.exports.ADAPTERS = ADAPTERS;
module.exports.IG_POLL = IG_POLL;
