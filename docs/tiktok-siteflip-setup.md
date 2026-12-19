# TikTok SiteFlip Studio — setup

SiteFlip turns the three worst local websites in a city + niche into a 60-second 9:16 "website makeover" video, posts it, and queues one zero-pitch DM per featured business.

**Where it lives:** `/agents/tiktok-siteflip.html` (hub card **TikTok SiteFlip**, also `/dashboard/tiktok-makeover`).

```
Setup ──► discover ──► audit ──► generate-script ──► render ──► publish ──► DM queue
 UI      /api/tiktok-makeover/*                       │
                                                      └─ queued in Supabase, picked up by remotion/worker
```

The serverless API does everything that fits in a function (search, audit, script, voiceover, publish). Recording the sites and rendering the MP4 need a real browser and ffmpeg, so a **worker** does that (`remotion/`).

## 1. Database

Run **one** of these in the Supabase SQL editor:

- new install: `supabase-install-all.sql` (already includes this feature)
- existing project: `supabase-tiktok-makeover.sql` (safe to re-run)

It creates `tiktok_makeover_campaigns` and `tiktok_makeover_targets` with row-level security (`auth.uid() = user_id`; targets inherit through their campaign). Until it is run the UI says so and the API answers `503 migration_missing`.

## 2. Environment variables

Set these in Vercel (Project → Settings → Environment Variables). The studio's **Connections** panel shows which are missing and what happens without them.

| Variable | Needed for | If missing |
|---|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | everything (already set for Audema) | — |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_BASE_URL` | recordings, voiceover and the MP4 | **Rendering is blocked** (`503 missing_env`) |
| `OUTSCRAPER_API_KEY` or `GOOGLE_PLACES_API_KEY` | finding sites | paste a list / quick-add sites by hand |
| `GOOGLE_PAGESPEED_API_KEY` (alias `PAGESPEED_API_KEY`) | Lighthouse mobile numbers | HTML-signal audit only, labelled on each card |
| `ANTHROPIC_API_KEY` | AI-written script | deterministic template script, labelled |
| `ELEVENLABS_API_KEY` (+ `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`) | voiceover | captions-only video |
| `TIKTOK_CLIENT_KEY` + `TIKTOK_CLIENT_SECRET` + `TIKTOK_REFRESH_TOKEN` (or `TIKTOK_ACCESS_TOKEN`) | posting to TikTok | download the MP4 and post by hand |
| `TIKTOK_PRIVACY_LEVEL` | post visibility | `PUBLIC_TO_EVERYONE` |
| `INSTAGRAM_USER_ID` + `INSTAGRAM_ACCESS_TOKEN` | Reels cross-post | toggle shows "not connected" |
| `TWITTER_USER_ACCESS_TOKEN` | X cross-post | toggle shows "not connected" |
| `RENDER_WEBHOOK_URL` + `RENDER_WEBHOOK_SECRET` | wake a hosted worker | queue mode (worker polls) |

`.env.example` has every variable with comments.

## 3. The render worker

Needs Node 20+, ffmpeg-capable Chromium, and these in its environment: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and the five `R2_*` values. Put them in `remotion/.env` (git-ignored).

```bash
cd remotion
npm install
npx playwright install chromium
npm run worker          # polls for queued episodes (every 15 s)
```

Other modes:

| Command | What it does |
|---|---|
| `npm run worker:once` | process what is queued, then exit |
| `npm run worker:serve` | HTTP mode: `POST /render` (Bearer `RENDER_WEBHOOK_SECRET`) and `GET /health`; point `RENDER_WEBHOOK_URL` at it |
| `npm run worker -- --campaign <id> --recapture` | re-record the sites for one episode |
| `npm run studio` | Remotion Studio to tweak the composition (`remotion/TikTokMakeover.tsx`) |

On a root-less container set `CHROMIUM_NO_SANDBOX=1`; to use a system browser set `BROWSER_EXECUTABLE`. A job claimed by a worker that then dies is re-queued after `WORKER_STALE_MS` (20 minutes).

**Lambda rendering (optional).** `npm run lambda:deploy` deploys the Remotion function and site and prints `REMOTION_AWS_REGION`, `REMOTION_LAMBDA_FUNCTION_NAME`, `REMOTION_LAMBDA_SERVE_URL`; set all three on the worker and it renders on AWS instead of locally. Site recording still happens on the worker. *This path type-checks but has not been run against a real AWS account — try one episode before relying on it.*

## 4. Your first episode

1. Open **TikTok SiteFlip** from the hub.
2. **New Episode Setup** — enter city + niche → **Find 3 Worst Sites** (or quick-add three sites).
3. **Audit & Script Studio** — paste the **Webese.ai preview link** for each of the three (it is the "AFTER" in the video), then **Write the script**, edit if you like, then **Voice it & render**.
4. **Video Preview & TikTok Publish** — watch the render tracker; when the MP4 appears, check the caption and **Publish to TikTok**.
5. Paste the live TikTok URL into **Live TikTok link**.
6. **Zero-Pitch DM Queue** — **Copy DM** for each business, send it from the linked profile, **Mark sent**.

The DM is deliberately not a pitch:

> Hey {business_name}, we featured your business in our {city} {niche} design makeover series today — thought you'd want to see! {post_url}

## 5. TikTok caveats

- **Audit.** Un-audited TikTok apps can only post `SELF_ONLY` (private). Set `TIKTOK_PRIVACY_LEVEL=SELF_ONLY` while testing; public posting needs TikTok's app audit.
- **Verified domain.** SiteFlip uses `PULL_FROM_URL`, so TikTok downloads the MP4 from `R2_PUBLIC_BASE_URL`. TikTok requires that URL prefix to be verified for your app (Developer Portal → Content Posting API → URL properties).
- **No post link comes back.** TikTok processes the upload asynchronously and does not return a public URL. Paste it into step 3 once the video is live; DMs fill `{post_url}` from it, and the queue warns while it is empty.
- **X** gets a text post linking to the video, not a native video upload.
- **Instagram** posts a Reel (the server polls until Instagram finishes processing, up to ~90 s).
- Tagging: TikTok handles are added to the TikTok caption and Instagram handles to the Reel caption, only where a handle was actually found on the business's site.

## 6. Checks

```bash
python3 scripts/build-install-all.py --check     # install-all SQL is current
node tests/tiktok-makeover/run.js                # API + helper tests
cd remotion && npm run build && npm test         # tsc --noEmit, Remotion bundle, timeline tests
```
