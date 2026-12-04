# Vercel Deployment Setup Guide

## Environment Variables Configuration

### Required Environment Variables

Your Audema application requires the following environment variable to be set in Vercel:

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `ANTHROPIC_API_KEY` | Your Claude API key from Anthropic | ✅ Yes |
| `SUPABASE_URL` | Supabase project URL (already set for auth) | ✅ Yes |
| `SUPABASE_ANON_KEY` | Supabase anon key (already set for auth) | ✅ Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key — needed for the MCP server to bypass RLS | ✅ For MCP |
| `MCP_SECRET` | Bearer token that MCP clients must send — set to any long random string | ✅ For MCP |

---

## Agent Mission metering — what makes the plan tiers real

The Agent Mission is the unit the pricing is built on: customers aren't limited to a few agents, they have the whole department and are limited by how much work it performs. `api/mission-usage.js` enforces that, gating Scotty's multi-agent missions before the expensive planning call — the same shape as the AI-image credit gate.

No new env vars. Uses `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.

### Setup

1. Run `supabase-mission-usage.sql` in Supabase Dashboard → SQL Editor. It creates the `mission_usage` counter, an atomic `increment_mission_usage()` function, and adds a `profiles.mission_limit` override column.
2. Nothing else. The gate activates automatically once the table exists.

### ⚠️ The allowance numbers are placeholders

The published pricing describes allowances qualitatively — Start gets "limited monthly Agent Missions", Growth a "substantially larger monthly Agent Mission allowance" — without stating figures. The defaults below are scaled to the price points so the mechanism is real and testable, but **they are a commercial decision, not a technical one**:

| Plan | Monthly missions | Plan | Monthly missions |
|------|-----------------|------|-----------------|
| Free | 3 | Agency Starter | 100 |
| Start | 20 | Agency Growth | 300 |
| Growth | 60 | Agency Pro | 1,000 |
| Scale | 150 | Agency Enterprise | uncapped |
| Autonomous | 500 | Enterprise | uncapped |

Change them in **one place**: `MISSION_ALLOWANCES` in `api/_lib/plan-limits.js`. Then set `PLACEHOLDER_ALLOWANCES = false` in the same file — until you do, the UI labels the allowance "provisional" rather than quoting it as settled policy.

Per-account exceptions don't need a code change: `UPDATE profiles SET mission_limit = 250 WHERE email = '<customer>';` overrides the table for that account.

### Behaviour worth knowing

- **Scoped per account per calendar month (UTC)**, not per site. An agency's capacity is pooled across its client businesses, matching "agency users then purchase additional marketing capacity where necessary".
- **A broken meter never blocks a paying customer.** If metering is unconfigured, unreachable, or the increment fails, the mission proceeds and the response says it wasn't counted. A broken meter is an operator problem; it must not look like a billing wall.
- **Only full multi-agent missions are metered.** Individual agents keep working when the allowance is spent, and the block message says so.
- **The count is server-side.** `MissionStore` is localStorage, which a customer can clear — fine for "what am I working on", useless as a billing record.
- The increment is a single atomic upsert, so two missions started simultaneously can't both read the same count and both write count+1.

---

## Government Funding Room — multi-region grant discovery

Admin-only (`/admin/grants.html`). Sweeps government funding sources across Australia, the UK, the EU and the US weekly and files genuinely relevant opportunities into the funding pipeline at stage *discovered*.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `CRON_SECRET` | Same bearer token the other cron jobs use | ✅ For the weekly sweep |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | To file discoveries | ✅ |

### Setup

1. Run `supabase-grants.sql` in Supabase Dashboard → SQL Editor. It is safe to re-run — the region/provenance columns are added by `ALTER ... IF NOT EXISTS` as well as being in the `CREATE TABLE`.
2. The cron entry is already in `vercel.json` (`/api/cron-grant-watch`, Mondays 20:00 UTC).
3. **Verify each source before trusting the feed** — see below.

### ⚠️ The source adapters are unverified against live endpoints

`api/_lib/grant-sources.js` was written against each publisher's documented contract, but **every government host was blocked by egress policy in the environment it was written in**, so none of the four adapters has ever made a real request. Their live response shapes are unconfirmed.

They are built to fail loudly rather than quietly: each distinguishes "returned nothing" from "returned something unrecognised", and the second reports a sample of what actually arrived. But you should confirm them yourself on the first deploy:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<your-domain>/api/cron-grant-watch?dryRun=1"
```

`dryRun=1` fetches every source and reports what each returned — counts, one normalised example record, or the parse failure plus a slice of the payload — **without writing anything**. Add `&source=us_grants_gov` to check one at a time.

| Source | Region | Mode | Confidence |
|--------|--------|------|-----------|
| `us_grants_gov` | US | Public JSON API (`api.grants.gov/v1/api/search2`) | Highest — documented, key-free, stable |
| `eu_funding_tenders` | EU | Portal search API (`api.tech.ec.europa.eu`, public `SEDIA` key) | Medium — less formally documented |
| `uk_gov_search` | UK | GOV.UK search API (`www.gov.uk/api/search.json`) | Medium — documented, but broad content search rather than a grants index, so expect noise and no close dates |
| `au_business_gov` | AU | HTML scrape of `business.gov.au/grants-and-programs` | Lowest — no open API exists; a site redesign breaks it (and will report itself as broken) |

### What it does and deliberately does not do

- Only opportunities matching at least one relevance term (AI, SME, marketing, productivity, innovation, commercialisation, export, R&D, digital adoption…) are filed. The matched terms are stored on the row and shown in the UI, so a bad match is visible as a bad match.
- Discoveries arrive **unscored**, at stage *discovered*. Discovery is not assessment — nothing is auto-scored, and nothing skips the Grant Readiness Scorecard.
- A run inserts at most 40 new rows, and says so when it caps. Drowning the pipeline is the failure mode the scored pipeline exists to prevent.
- Dedupe is on `(source_key, external_id)` with a unique index, so re-running is idempotent and an opportunity already moved along the pipeline is never resurrected.

---

## Billing — Stripe Checkout, Customer Portal, and webhook sync

Turns the plan tiers on `/index.html#pricing` and `/billing.html` into a real paid product. Card capture happens entirely on Stripe's own hosted pages (Checkout for signing up, Customer Portal for managing an existing subscription) — this app never touches card data. `profiles.plan`/`subscription_status` are only ever written by `api/stripe-webhook.js` once Stripe confirms a payment; a `protect_billing_columns` trigger (`supabase-billing.sql`) blocks every other write path, including a signed-in user hitting the Supabase REST API directly.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `OWNER_EMAIL` | The email address that owns this deployment. That account is granted `super_admin` on its next sign-in, so the admin console needs no manual SQL to bootstrap. Comma-separate for more than one. The address must be confirmed in Supabase before the role is granted. | ✅ To reach /admin |
| `STRIPE_SECRET_KEY` | Your Stripe secret key (`sk_test_...` / `sk_live_...`) | ✅ For billing |
| `STRIPE_WEBHOOK_SECRET` | The `whsec_...` signing secret Stripe gives you when you add the webhook endpoint | ✅ For billing |
| `STRIPE_PRICE_START_MONTHLY` / `STRIPE_PRICE_START_YEARLY` | Price IDs for the Start tier | ✅ For Start checkout |
| `STRIPE_PRICE_GROWTH_MONTHLY` / `STRIPE_PRICE_GROWTH_YEARLY` | Price IDs for the Growth tier | ✅ For Growth checkout |
| `STRIPE_PRICE_SCALE_MONTHLY` / `STRIPE_PRICE_SCALE_YEARLY` | Price IDs for the Scale tier | ✅ For Scale checkout |
| `STRIPE_PRICE_AUTONOMOUS_MONTHLY` / `STRIPE_PRICE_AUTONOMOUS_YEARLY` | Price IDs for the Autonomous tier | ✅ For Autonomous checkout |
| `STRIPE_PRICE_AGENCY_STARTER_MONTHLY` / `..._YEARLY` | Price IDs for Agency Starter | Optional (Agency tiers link to "Contact Sales" by default — set these only if you want self-serve Agency checkout too) |
| `STRIPE_PRICE_AGENCY_GROWTH_MONTHLY` / `..._YEARLY` | Price IDs for Agency Growth | Optional |
| `STRIPE_PRICE_AGENCY_PRO_MONTHLY` / `..._YEARLY` | Price IDs for Agency Pro | Optional |
| `PUBLIC_APP_URL` | Same variable Pat's email links use — Checkout/Portal success/cancel/return URLs fall back to the request's own `Host` header if unset | Optional |

`enterprise` and `agency_enterprise` are intentionally never sold through Checkout — both are custom-priced and sold off-platform (see `api/_lib/plans.js`); their buttons on the pricing pages are `mailto:` links, not checkout calls.

### Setup

1. Run `supabase-billing.sql` in Supabase Dashboard → SQL Editor (after `supabase-intelligence-profiles.sql`, which it depends on for the plan enum). This adds the Stripe columns to `profiles`, the `billing_events` audit table, and the trigger that keeps them server-write-only.
2. In the Stripe Dashboard: create one Product per tier (Start/Growth/Scale/Autonomous, plus Agency tiers if you want self-serve there too), each with a monthly and a yearly Price. Copy each Price ID into the matching env var above.
3. In the Stripe Dashboard: **Developers → Webhooks → Add endpoint** → URL `https://<your-domain>/api/stripe-webhook`, events `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
4. Test end-to-end in Stripe test mode: sign up → visit `/billing.html` → pick a tier → complete Checkout with Stripe's `4242 4242 4242 4242` test card → confirm the webhook fires (Stripe Dashboard shows delivery attempts) → confirm `profiles.plan` updated → confirm `/billing.html` now shows "Manage Billing" opening the real Customer Portal.
5. Set a user's plan manually if you ever need to bypass Stripe entirely (comps, manual invoicing): `UPDATE profiles SET plan = 'growth' WHERE email = '<customer>';` — run as the Postgres superuser in the SQL Editor (the `protect_billing_columns` trigger allows this because it isn't a PostgREST request, i.e. `auth.uid()` is null there).

### What changed

- **`supabase-billing.sql`** (new) — Stripe fields on `profiles`, `billing_events` audit table, `protect_billing_columns` trigger.
- **`api/_lib/stripe-rest.js`** (new) — a small fetch-based Stripe REST client (no `stripe` npm package — this repo has zero npm dependencies, same reasoning as `api/_lib/supabase-rest.js`).
- **`api/_lib/plans.js`** (new) — the one place mapping each self-serve plan name to its Stripe Price ID env vars.
- **`api/stripe-checkout.js`** (new) — authenticated; creates/reuses a Stripe Customer, returns a Checkout Session URL for a given plan+interval.
- **`api/stripe-webhook.js`** (new) — verifies Stripe's signature (same HMAC-SHA256 shape `api/resend-webhook.js` already uses for a different provider), applies `checkout.session.completed`/`customer.subscription.updated`/`customer.subscription.deleted` to `profiles`, logs every event to `billing_events`.
- **`api/stripe-portal.js`** (new) — authenticated; returns a Stripe Customer Portal session URL.
- **`web/billing.html`** (new) — current plan/status, tier grid with Checkout buttons, "Manage Billing" → Portal.
- **`web/index.html`**'s `#pricing` section — replaced the old flat single-price card with the real Start/Growth/Scale/Autonomous/Enterprise tiers plus an Agency Edition section, both linking into `/billing.html`.

---

## Pat — Email Delivery: Unsubscribe Compliance & Bounce Handling

Fixes the highest-severity finding from the 2026 Agent Audit: campaign sends had no `List-Unsubscribe` header (a hard Gmail/Yahoo/Apple requirement for bulk senders since May 2026) and nothing ever closed the loop when a send bounced or was marked as spam, so `contacts.status` sat unused.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `UNSUBSCRIBE_SECRET` | Signs the token in every unsubscribe link so it can't be forged. Falls back to `SUPABASE_SERVICE_ROLE_KEY` if unset — set a dedicated value if you'd rather not reuse that key for this. | Recommended |
| `SCORECARD_SECRET` | Signs the start token on public scorecard and waitlist pages (`/s/<slug>`), which stops instant bot submissions. Falls back to `UNSUBSCRIBE_SECRET`, then `SUPABASE_SERVICE_ROLE_KEY`. | Optional |
| `GEONAMES_USERNAME` | Blade area sweeps: the free GeoNames account that lists every state, county and town in a country. Sign up at geonames.org, then enable "free web services" on the account page. | Required for area sweeps |
| `SCREENSHOT_API_KEY` | The hosted screenshot service used by Nancy and by Chase's Site Capture (`/agents/chase-capture.html`). | Required for screenshots |
| `SCREENSHOT_PROVIDER` | `screenshotone` (recommended for full-page captures: 2×, scroll-to-load, sticky-header CSS, cookie-banner blocking), `browserless`, or `screenshotlayer` (the default; 1× only, can't hide sticky headers). Site Capture tells you which options the provider couldn't honour. Set up R2 to keep captures; without it a capture is returned once and not stored. | Optional |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Blade area sweeps writing into the Webese state trackers: the same service-account JSON the Webese Outreach platform uses (`WEBESE_GOOGLE_SERVICE_ACCOUNT_JSON` there), raw or base64. Each "Webese <State> Outreach Tracker" must be shared with its email as an Editor. | Only for Webese tracker writes |
| `WEBESE_DRIVE_FOLDER_ID` | Optional: only look for trackers in this Drive folder, as the Outreach platform does. | Optional |
| `WEBESE_TRACKER_USER_IDS` | Comma-separated Audema user ids (besides admins) allowed to write sweeps into the Webese trackers. | Optional |
| `RESEND_WEBHOOK_SECRET` | The `whsec_...` signing secret Resend gives you when you add a webhook endpoint | ✅ For bounce/complaint tracking |
| `PUBLIC_APP_URL` | Your deployment's public base URL, e.g. `https://app.yourdomain.com`. Falls back to the request's own `Host` header if unset — set this explicitly if you're behind a proxy/custom domain where that header isn't reliable. | Optional |

### What changed

- **`api/send-campaign.js`** now attaches `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers to every send, pointing at a signed link on `api/unsubscribe.js`. If `UNSUBSCRIBE_SECRET`/`SUPABASE_SERVICE_ROLE_KEY` isn't configured, sends still go out (nothing is blocked) but the response includes a `warnings` array saying so — check for that in Pat's UI/QA flow.
- **`api/unsubscribe.js`** (new, public, no login required) — `GET` shows a confirmation page; `POST` (what mail clients send for one-click unsubscribe, and what the confirmation page's form submits to) flips the contact's `status` to `'unsubscribed'` in Supabase. Only works for recipients that came from a saved segment (i.e. had a real `contacts` row) — an ad-hoc pasted recipient has no CRM record to flip, and still sees a confirmation page rather than an error.
- **`api/resend-webhook.js`** (new) — verifies Resend's Svix-style webhook signature (HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${raw body}`, keyed by the base64-decoded `whsec_` secret) and sets `contacts.status` to `'bounced'` on a **permanent** bounce or `'complained'` on a spam complaint. Transient bounces (full mailbox, greylisting) are deliberately left alone — that's not a signal to stop emailing someone. Requires `contact_id` to be present in the event's echoed-back tags, which only happens for recipients sent with a real contact — see above.

### Setup

1. In the Resend dashboard: **Webhooks → Add Endpoint** → URL `https://<your-domain>/api/resend-webhook`, events `email.bounced` and `email.complained`. Copy the signing secret into `RESEND_WEBHOOK_SECRET`.
2. No new Supabase table needed — this only writes to the `status` column `supabase-audience.sql` already created.
3. Send a real campaign to a segment-loaded recipient and confirm the outgoing message actually carries `List-Unsubscribe`/`List-Unsubscribe-Post` headers (most email clients' "view original" shows raw headers).

**Not yet covered by this pass**: `api/send-email.js` (Chase's one-off/sales-sequence sends) doesn't attach these headers — those recipients aren't audience `contacts` rows today, so there's no contact record for a webhook or unsubscribe link to act on. Revisit once sales-sequence prospects have a server-side record to update.

---

## Pulse Social Studio — Real AI Ad Image Generation

The "✨ Generate Ad Image" button on each ad card in Social Studio (`web/agents/social-agent.html`) creates a real, finished PNG/JPEG/WEBP creative — headline, supporting line, and CTA baked in as real on-image typography, using direct-response ad design principles — via `api/generate-ad-image.js`, proxied server-side so the key never reaches the browser.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `OPENAI_API_KEY` | Same key already used by `api/openai.js` — no separate key needed | ✅ For AI ad images |
| `OPENAI_IMAGE_MODEL` | Image model to request (ad images and Nancy's OpenAI images) | Optional (defaults to `gpt-image-2.5-flare`) |

Without `OPENAI_API_KEY`, the button returns a clear "not configured" error — a free, instant, no-API-key "quick template" fallback (deterministic SVG background + typography, via `api/render-social-image.js`) stays available underneath every card either way, clearly labeled as a placeholder rather than a finished ad.

Generated images upload to a hosted bucket (Cloudflare R2 preferred, Supabase Storage as a fallback — see "Hosted storage" below) as the quick-template ones (`api/render-social-image.js`), giving a real hosted URL — which is what unlocks Instagram/TikTok publishing, since those platforms reject `data:` URIs.

**Publishing stays manual until platform credentials are added.** Every approved post/image can be pushed to Pat and published with one click today. Once you add a given platform's credentials (`META_PAGE_ACCESS_TOKEN`, `LINKEDIN_ACCESS_TOKEN`, `TWITTER_USER_ACCESS_TOKEN`, `INSTAGRAM_USER_ID` + Meta token, `TIKTOK_ACCESS_TOKEN` — see `api/publish-social-post.js`), that platform starts publishing automatically too: `api/cron-auto-publish.js` already runs every 15 minutes via the Vercel Cron entry in `vercel.json`, publishing anything scheduled through Beeker's calendar with no further code changes needed.

### AI image credit quota

Each real AI image generation call costs money, so `api/generate-ad-image.js` meters usage against a per-site credit balance stored in Supabase (`supabase-credits.sql` — run it after `supabase-intelligence-profiles.sql`). The balance is shared by everyone working on the same intelligence profile/site (falling back to the legacy `project_id` scope), not per individual login.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `AD_IMAGE_CREDIT_COST` | Credits deducted per successful image generation | Optional (defaults to `100`) |
| `DEFAULT_CREDIT_BALANCE` | Starting balance for a site's first-ever image generation | Optional (defaults to `20000`, i.e. 200 images at the default cost) |

At 0 remaining credits, generation is paused before the OpenAI call is made (never billed) and the UI shows an "Out of AI image credits — Upgrade for more credits →" prompt linking to `/index.html#pricing`. That's currently a message only — no payment is collected automatically. To actually sell credit top-ups, wire a real checkout (e.g. Stripe) that inserts/updates a `credit_balances` row (increase `credits_total`) on successful payment; the metering logic already reads whatever's in that table, so no changes to `api/generate-ad-image.js` would be needed for that follow-up.

Metering only activates when both a site/profile scope *and* `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` are present — without either, image generation proceeds unmetered rather than blocking users who haven't set up Supabase or picked an active site yet.

---

## Brand Kit — the account's own logo/colors/fonts, shared across every generated ad

Before this, every ad/creative generation call was left to invent its own look — a free-text "visual direction" field was the only lever, so two ads for the same business could come back with different colors and no logo at all. `api/brand-kit-upload-logo.js` plus the "Your Brand Kit" panel at the top of `web/marketing/brand.html` fixes that: upload the account's real logo once, set its hex colors and font names once, and Social Studio's AI ad images (`api/generate-ad-image.js`) and quick-template creatives (`api/render-social-image.js`) both pull from it automatically on every generation from then on.

Deliberately a NEW table (`brand_kits`), not a repurposing of `nancy_brands` (Nancy's own per-website research record, keyed differently and used for a different purpose) or BusinessBrain (which stays the source of truth for text — company name, tagline, positioning; this table owns only the visual fields nothing else in the schema had anywhere).

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` / `R2_PUBLIC_BASE_URL` | Same Cloudflare R2 credentials as everything else that stores a generated asset (see "Hosted storage" below) — the logo needs a real public URL, not a `data:` URI, to be reusable in later generation requests | ✅ For logo upload |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Already required above | ✅ Yes |

### Setup

1. Run `supabase-brand-kit.sql` in Supabase Dashboard → SQL Editor (or re-run `supabase-install-all.sql`, which now includes it). Creates `brand_kits` — one row per business (intelligence profile or project, same dual-scope model as `credit_balances`/`social_posts`), RLS-protected the same way as `social_posts` (owner/editor can write, viewer can read).
2. Configure R2 if it isn't already (see below) — without it, the logo upload button returns a clear "R2 storage is not configured" error rather than failing silently; colors and fonts still save fine either way (they're a direct, RLS-protected write, not a file upload).
3. On `web/marketing/brand.html`, select a business at the top of the app, then use the new "Your Brand Kit" panel to upload a logo and set colors/fonts — or use "Detect from website" (below) to pre-fill most of it automatically.

**Scope so far:** wired into the two Social Studio image endpoints only (`generate-ad-image.js`, `render-social-image.js`). `api/generate-video.js` has no brand/logo parameter at all yet — video is a separate, larger lift (real compositing, not just a prompt field). `api/generate-website-mockup.js` deliberately does NOT use this — that endpoint builds outreach mockups for a *prospect's* business, not the account's own, and explicitly avoids using the account's real branding for that reason.

### Auto-detect from a website URL

`api/brand-kit-auto-detect.js` + the "Detect from website" control in the Brand Kit panel: paste the business's own site and it proposes a logo, primary/secondary/accent colors, and heading/body font names, pulled directly from the page's own markup and CSS — no AI call, the same deterministic regex extraction Nancy already uses (`api/_lib/nancy-colours.js`) plus a new `api/_lib/logo-detect.js` (checks, in order: an `<img>` naming "logo" in its class/id/alt/src, then `og:image`, then `apple-touch-icon`, then a favicon link or `/favicon.ico`). A found logo is re-hosted to R2 so it doesn't depend on the original site staying up. Nothing is auto-saved — the result fills in the form fields for review, and the existing "Save Brand Kit" button still has to be clicked. Anything it couldn't find (no declared colors, no font names) comes back as an honest warning, never a guessed value.

Uses the same R2/Supabase env vars as the rest of the Brand Kit above — no separate configuration needed. Note: `intelligence_profiles` has no stored website URL column today (only the legacy `projects.url` does), so this asks for the URL directly rather than assuming one is already on file; `brand_kits.website_url` remembers it afterward so detection can be re-run later without retyping it.

---

## Campaign Sequence — organic pain-amplification arcs, and posting from a personal LinkedIn profile

Every other content generator in this app (`generate-social-posts.js`, `generate-ads.js`) deliberately produces INDEPENDENT posts — `generate-social-posts.js` even has a hard rule that no two posts in a batch may share a hook structure, since the point there is variety. A real organic-then-paid LinkedIn campaign works the opposite way: a deliberate sequence that names the problem first, builds recognition and engagement over several posts, and only introduces the product in the final one — then a retargeting layer picks up whoever engaged. `api/generate-campaign-sequence.js` is the one place that narrative arc gets generated on purpose, available as the "📅 Campaign Sequence" mode in Social Studio (`web/agents/social-agent.html`).

- **The arc**: a fixed 7-stage vocabulary (Pain → Agitate → Social Proof/Contrast → Cost of Inaction → Objection/Procrastination → Positioning → Solution). Requesting fewer posts (3 or 5) takes an evenly-spaced subset, always keeping the first (Pain) and last (Solution) stage. Every post before "Solution" is instructed not to mention the product/brand at all.
- **Scheduling**: the UI computes a fixed Mon/Wed/Fri cadence client-side from a start date you pick (default: the next Monday) — the server has no opinion on dates, it only returns the ordered posts. Each post is saved to `social_posts` with `scheduled_at` already set (via `SocialPostsStore.createBatch`'s new `scheduledAt` field), landing straight in the "scheduled" queue on `web/marketing/social-media.html` instead of `pending_review`.
- **No new env vars or schema** — reuses `ANTHROPIC_API_KEY`, `social_posts`' existing `scheduled_at`/`metadata` columns (funnel stage and sequence position are stored in `metadata`), and the same streamed-SSE + 145s-timeout request shape already fixed in `generate-social-posts.js`/`generate-ads.js`.

### Posting from a personal LinkedIn profile as well as the Company Page

A real pain-amplification campaign is meant to run from BOTH the founder's personal profile (for the pain/recognition posts — people engage with a person more than a brand) and the Company Page (for credibility/product posts). `api/publish-social-post.js` now has a second, real LinkedIn adapter for this:

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `LINKEDIN_PERSON_ACCESS_TOKEN` | A LinkedIn OAuth token authorized by the specific member who will post, with the `w_member_social` scope (not `w_organization_social` — that's the existing Company Page token above, a different grant even from the same LinkedIn app) | ✅ For personal-profile publishing |
| `LINKEDIN_PERSON_URN` | That member's own URN, e.g. `urn:li:person:AbCdEfGhIj` — found via LinkedIn's `/v2/me` endpoint using their token, not the Company Page's numeric ID | ✅ For personal-profile publishing |

On `web/marketing/social-media.html`'s scheduled-post queue, a LinkedIn post now shows two publish buttons: "Publish Now" (Company Page, existing) and "Publish to Personal Profile" (new) — both send the same post content, just through a different adapter/credential pair. Until these two env vars are set, the personal button honestly reports `not_connected` naming them, the same pattern as every other unconfigured platform.

---

## Hosted storage — Cloudflare R2

Ad creative that needs a real public URL (Instagram/TikTok publishing, mainly) uploads to Cloudflare R2 when configured, falling back to Supabase Storage otherwise — purely additive, nothing breaks if you only have one or neither set up.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `R2_ACCOUNT_ID` | Cloudflare account ID | For R2 |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 API token credentials (S3-compatible) | For R2 |
| `R2_BUCKET_NAME` | The R2 bucket to upload into | For R2 |
| `R2_PUBLIC_BASE_URL` | A custom domain or the bucket's `r2.dev` URL, used to build the returned public URL | Optional but effectively required — without it, uploads succeed but no fetchable URL comes back |

Implemented via hand-rolled AWS SigV4 request signing (`api/_lib/r2.js` — Node's built-in `crypto` only, no `aws-sdk` dependency, matching this project's zero-npm-dependency `api/*.js` convention), since R2 exposes an S3-compatible API. `api/_lib/` is not treated as a route by Vercel — it's a shared module imported by `api/generate-ad-image.js` and `api/render-social-image.js`.

Both the web app and the standalone AdForge MCP server (`audema-adforge-mcp/`) can share the **same R2 bucket** under different key prefixes — `social-creatives/` for the web app, `adforge/` for AdForge's exported creative — so a file exported from either one is reachable the same way. AdForge needs its own copy of the same four `R2_*` env vars in its own `.env` (see `audema-adforge-mcp/.env.example`); they aren't shared automatically since AdForge runs as a separate local process, not on Vercel.

SigV4 is a stable, long-documented public standard, not a shifting vendor API contract — but a signing bug still fails loudly and immediately (403 `SignatureDoesNotMatch`), never silently. Verify with one real image generation after adding credentials and confirm the object actually appears in the R2 bucket.

---

## Reel Video Studio — Seedance 2.0 AI Video Generation

Reel's "AI Video Generator" panel (`web/agents/video-agent.html`) turns a text prompt (or a prompt + reference image) into a real rendered video clip via Seedance 2.0, proxied server-side through `api/generate-video.js` — the API key never reaches the browser.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `ARK_API_KEY` | API key from your BytePlus/Volcengine Ark console (the name their own docs use). Checked first. | ✅ For video generation |
| `SEEDANCE_API_KEY` | Fallback API key variable, used only if `ARK_API_KEY` isn't set — for non-Ark providers of Seedance 2.0 | Optional |
| `SEEDANCE_API_BASE_URL` | Base URL for the provider's REST API. Defaults to the BytePlus (international) Ark endpoint `https://ark.ap-southeast.bytepluses.com/api/v3`. Volcengine mainland-China accounts need `https://ark.cn-beijing.volces.com/api/v3` instead. | Optional |
| `SEEDANCE_MODEL` | The exact Model/Endpoint ID from your Ark console (Model Inference → Endpoints) — Ark frequently requires the provisioned Endpoint ID (e.g. `ep-20240611094208-xxxxx`), not a generic model name | Optional (defaults to `seedance-2-0`, which will 404 on most Ark accounts — set this to your real endpoint ID) |

**Provider note:** Seedance 2.0 ships through more than one host, and exact field names vary slightly per host. `api/generate-video.js` implements the Ark-style async task contract (`POST .../contents/generations/tasks` → task id, `GET .../contents/generations/tasks/{id}` → status + video URL), which is the pattern ByteDance's video models have used since Seedance 1.0. If you're on a different provider (fal.ai, Replicate, OpenRouter, etc.), point `SEEDANCE_API_BASE_URL`/`SEEDANCE_MODEL` at it and adjust the two small request/response-shaping blocks in `api/generate-video.js` to match — everything else (validation, the create→poll contract the client speaks) stays the same. Verify the exact contract against your provider's live docs before going to production; third-party API surfaces move fast.

Without `ARK_API_KEY`/`SEEDANCE_API_KEY` set, the Generate Video button returns a clear "not configured" error instead of failing silently — the rest of Reel (Claude-powered scripts, the script-to-scene handoff) keeps working either way.

**Set the R2 variables too if you use video.** The generator returns a signed link that expires within hours. With R2 configured, `api/generate-video.js` copies each finished video into your own bucket and hands back a durable URL. Without it, the video is still generated and downloadable, but the gallery and any social post scheduled around it carry a link that will die — the UI marks every such video "this link will expire" rather than letting it quietly rot into a broken player.

There is no Tavus avatar-video integration. A client-side adapter for it existed but could never run: it required a paid Tavus key in browser config, and called `tavusapi.com` directly, which a browser blocks on CORS. It has been removed. Avatar video would need a server-side proxy in the shape of `api/generate-video.js`.

---

## Business Brain — Per-Project Memory + History

Business Brain previously lived only in browser `localStorage`, shared globally across every project with no version history — so clearing browser data, switching devices, or an accidental "Overwrite all fields" click could silently destroy it with no way back.

This is now fixed:
- **Per-project**: each project gets its own Business Brain, keyed off the same `projects` table/current-project pointer used elsewhere in the app.
- **Cloud-synced**: every save mirrors to Supabase (`business_brain` table) in the background — localStorage stays as the instant-read cache, Supabase is the durable copy.
- **Versioned**: every save also appends to `business_brain_history` (last 20 kept per project). Click **History** on the Business Brain page to browse and restore any previous version — restoring itself creates a "Before restore" snapshot first, so nothing is ever truly lost.

### Setup

1. Run `supabase-business-brain.sql` in Supabase Dashboard → SQL Editor.
2. No new env vars needed — this uses the same `SUPABASE_URL`/`SUPABASE_ANON_KEY` client-side auth already configured.
3. On first visit to Business Brain after this update, if pre-migration global data is found (and the current project's brain is still empty), a prompt lets you assign it to whichever project it belongs to.

---

## Intelligence Profiles — Multi-Business Intelligence Layer

One intelligence profile = one business's complete Intelligence Layer (Business Brain, cloud-synced and versioned). Users switch the active profile to work across multiple businesses; agencies manage one profile per client.

**Plan limits** (enforced server-side by a Postgres trigger and mirrored in the UI):

| Plan | Profiles |
|------|----------|
| Free / Start / Growth / Scale / Autonomous | 1 |
| Agency Starter | 5 |
| Agency Growth | 15 |
| Agency Pro | 50 |
| Enterprise / Agency Enterprise | Admin-configured per account |

### Setup

1. Run `supabase-business-brain.sql` first (if not already), then `supabase-intelligence-profiles.sql` in Supabase Dashboard → SQL Editor.
2. No new env vars — uses the existing client-side Supabase auth.
3. Set a user's plan in the `profiles` table (`plan` column: `free` / `start` / `growth` / `scale` / `autonomous` / `enterprise` / `agency_starter` / `agency_growth` / `agency_pro` / `agency_enterprise`).
4. **Enterprise accounts**: an admin sets the custom allowance directly on the account row — `UPDATE profiles SET plan = 'enterprise', intel_profile_limit = <N> WHERE email = '<customer>';` — sized to what the customer pays for.

### How it works

- The Business Brain page shows a **profile selector** (when more than one exists) and a **⚙ Profiles** manager: create (limit-enforced), rename, delete, switch. Switching reloads the Brain into that profile's data instantly, then hydrates from the cloud.
- On first login a "Default" profile is auto-created; pre-profile local Brain data is offered for one-click import.
- Shared access is built in at the schema level: `intelligence_profile_members` grants owner/editor/viewer roles on a profile to other users (RLS-enforced), ready for team features.
- Data isolation: each profile has its own `business_brain` row, its own last-20 snapshot history, and its own localStorage cache key. Legacy per-project scoping still works as a fallback for accounts that haven't run the migration.

---

## Switching Between Multiple Sites/Clients — what's actually wired to what

This app has **two separate multi-tenancy concepts** that are not reconciled with each other — there's no foreign key or shared ID between them. Knowing which is which matters when debugging "why didn't switching sites change this page."

| | `projects` table | `intelligence_profiles` table |
|---|---|---|
| **What it represents** | An SEO tracking target: URL, sitemap, crawl depth, keywords | A business/client identity: name, brand, ICP, positioning |
| **Active pointer** | `localStorage['seo-current-project']`, set by `ProjectService.setCurrentProject()` | `localStorage['intel_active_profile']`, set by `IntelligenceProfiles.setActiveProfile()` |
| **Drives** | `dashboard.html`, the classic SEO audit chain (`seo-audit.js`, `analysis-engine.js`) | Business Brain, and — via each store's `getScope()`/`_key()` fallback chain (profile first, project second) — Audience Manager (Beeker), Social Studio, Pat, Sales Intelligence, LinkedIn Outreach |
| **Switcher UI** | `dashboard.html`'s topbar dropdown (fixed — see below; previously **cosmetic only**, it relabeled a button and never called `setCurrentProject()`) | The global `site-switcher-mount` widget (`web/js/site-switcher.js`) in the nav of `hub.html` and the 5 agent pages above, plus Business Brain's own inline `⚙ Profiles` panel |

**What this means in practice**: switching your active site via the global switcher (hub/agent pages) changes what Business Brain, Audience Manager, Social Studio, Pat, Sales Intelligence, and LinkedIn Outreach show — it does **not** change which SEO project the dashboard is tracking, and vice versa. For a single-business account this is invisible (there's only ever one of each). For an agency running multiple clients, you currently manage "which SEO project" and "which client's marketing" as two independent switches, not one.

Unifying them into one canonical "site" concept is a real data-model decision (merge the tables, or add a mapping table linking a `project_id` to an `intelligence_profile_id`) — not something to silently paper over. Flagging it here rather than pretending it's already unified.

### `web/js/site-switcher.js` — the global switcher

- Mounts wherever a page has `<div id="site-switcher-mount"></div>` in its nav + calls `SiteSwitcher.mount()`.
- Thin wrapper around `IntelligenceProfiles` — same plan limits, same `ensureActiveProfile()` auto-create-a-default-profile behavior.
- Switching reloads the page (the simplest reliable way to make every store on that page re-scope, since most compute their storage key from `localStorage` at call time rather than reactively).
- Syncs across open tabs via the `storage` event.

---

## A/B Testing MCP Server

The Aduma MCP server exposes your A/B experiment data to Claude so you can manage experiments, analyse results, generate tracking snippets, and trigger new ad creative directly from a chat interface.

### Step 1 — Run the Supabase migration

In Supabase Dashboard → SQL Editor → New query, paste and run the contents of `supabase-ab-testing.sql`.

This creates: `experiments`, `variants`, `goals`, `visitors`, `conversions` tables with RLS policies.

### Step 2 — Add env vars to Vercel

Add `SUPABASE_SERVICE_ROLE_KEY` (Settings → Environment Variables in Vercel Dashboard).
Set `MCP_SECRET` to a long random string — e.g. `openssl rand -hex 32`.

### Step 3 — Connect Claude Desktop or Cursor

Add to your Claude Desktop `claude_desktop_config.json` (or Cursor `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "aduma": {
      "type": "http",
      "url": "https://<your-vercel-domain>/api/mcp",
      "headers": {
        "Authorization": "Bearer <your-MCP_SECRET>"
      }
    }
  }
}
```

Restart Claude Desktop. You'll see "aduma" in the MCP tools panel.

### Available MCP Tools

| Tool | What it does |
|------|-------------|
| `list_experiments` | Show all experiments with status |
| `get_experiment_stats` | CVR, uplift %, statistical significance per variant |
| `create_experiment` | Create a new A/B test |
| `add_variant` | Add a variant (or control) to an experiment |
| `update_experiment` | Change status: draft → active → paused → finished |
| `declare_winner` | Mark variant as winner, close experiment |
| `create_goal` | Add a conversion goal (click / pageview / revenue) |
| `get_winning_copy` | List all winning copy from finished experiments |
| `generate_tracking_snippet` | Get the JS embed for any experiment |
| `generate_ads_from_winner` | Ad creative loop: winner copy → new ad variants |

### Example Claude workflow

```
You: "Create an experiment called 'Homepage hero CTA', add a control and a variant,
      set the goal to the #get-started button click, and give me the tracking snippet."

Claude: [calls create_experiment → add_variant × 2 → create_goal → generate_tracking_snippet]
        Here's your tracking snippet — paste it into your <head>...
```

```
You: "Check the stats on experiment abc123 and declare the winner."

Claude: [calls get_experiment_stats]
        Variant B has 14.2% CVR vs 12.1% control (+17.3%, p=0.02) — statistically significant.
        [calls declare_winner]
        Winner declared. Want me to generate new ads based on this winning copy?
```

---

## Chase — Prospect Discovery & Enrichment (Real Data Only)

Chase's Discover tab finds real businesses and enriches them through a five-source chain — every source is a real API call or a hard stop, never an invented fallback. This matters: cold-emailing or cold-calling a hallucinated business/contact is a real CAN-SPAM/TCPA exposure, not just an embarrassment, so the app refuses to run the discovery step at all without a working Perplexity key rather than quietly inventing businesses.

**The chain**, per prospect, once discovered via Perplexity:

1. **Perplexity** (`PERPLEXITY_API_KEY`, already covered above) — live web search finds the business in the first place, and later searches for its public profiles/social links.
2. **Google Places** (`api/places.js`) — verifies the business is real and pulls its actual address, phone, rating, and website (or confirms it has none) directly from Google's own data.
3. **Website crawl** (`api/crawl.js`) — no extra key needed; fetches the business's own site (if it has one) for listed emails/socials.
4. **Hunter.io** (`api/hunter.js`) — domain-level email discovery from a broader database than what's listed on the site itself.
5. **Apollo.io** (`api/apollo-enrich.js`) — real firmographic data (industry, employee count, LinkedIn) and real people Apollo has on file at that domain with owner/founder/decision-maker titles. This is what replaces "AI-invented owner names" with an actual name Apollo has verified — or an honest empty result if Apollo has nothing on file. Apollo's search step doesn't return email addresses (a separate, credit-costing enrichment call would be needed for that); Hunter.io covers that gap instead.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `PERPLEXITY_API_KEY` | Already covered above — discovery is hard-blocked without it | ✅ For Discover tab at all |
| `GOOGLE_PLACES_API_KEY` | From Google Cloud Console → enable "Places API (New)" → create an API key | For Places verification step |
| `HUNTER_API_KEY` | From hunter.io → API dashboard | For Hunter email discovery step |
| `APOLLO_API_KEY` | From Apollo → Settings → Integrations → API Keys. This is Apollo's own REST API key — separate from any Apollo MCP connector a Claude session might have; the deployed app needs its own key since there's no Claude session in the loop for your actual users. | For Apollo firmographic/contact step |

Every step in the chain degrades gracefully and independently — if a given key isn't configured, that step is silently skipped (logged to the browser console) and the prospect keeps whatever real data the other steps found. Nothing is ever backfilled with a guess.

---

## How to Add Environment Variables in Vercel

### Option 1: Via Vercel Dashboard (Recommended)

1. **Go to your project** in the Vercel Dashboard
2. Navigate to **Settings** → **Environment Variables**
3. Add the following variable:
   - **Key**: `ANTHROPIC_API_KEY`
   - **Value**: Your Claude API key (starts with `sk-ant-api...`)
   - **Environments**: Select all (Production, Preview, Development)
4. Click **Save**
5. **Redeploy** your application for changes to take effect

### Option 2: Via Vercel CLI

```bash
# Install Vercel CLI if you haven't already
npm i -g vercel

# Add the environment variable
vercel env add ANTHROPIC_API_KEY

# Follow the prompts to enter your API key
# Select all environments when prompted
```

---

## How to Get Your Claude API Key

1. Go to [Anthropic Console](https://console.anthropic.com/)
2. Sign in or create an account
3. Navigate to **API Keys**
4. Click **Create Key**
5. Copy your API key (format: `sk-ant-api...`)
6. Store it securely and add it to Vercel environment variables

---

## Architecture: Secure API Proxy

### Why We Use a Serverless Function

Your application uses a **secure server-side proxy** to protect your API key:

```
┌─────────────────────────────────────────────────────────────┐
│  OLD SETUP (Insecure) ❌                                     │
├─────────────────────────────────────────────────────────────┤
│  Browser → Anthropic API (with exposed API key)             │
│  ⚠️ API key visible in browser network tab                  │
│  ⚠️ Anyone can steal and abuse your API key                 │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  NEW SETUP (Secure) ✅                                       │
├─────────────────────────────────────────────────────────────┤
│  Browser → /api/claude → Anthropic API                      │
│           (Vercel Function)                                  │
│  ✅ API key stored securely in Vercel environment variables │
│  ✅ Never exposed to browser                                │
│  ✅ Server-side only                                        │
└─────────────────────────────────────────────────────────────┘
```

### Files Modified

1. **`/api/claude.js`** (NEW)
   - Vercel serverless function
   - Proxies requests to Anthropic API
   - Uses `ANTHROPIC_API_KEY` from environment variables
   - Handles both streaming and non-streaming responses

2. **`/web/js/claude-service.js`** (UPDATED)
   - Changed from direct Anthropic API calls
   - Now calls `/api/claude` endpoint
   - Removed insecure client-side API key handling
   - Removed `getApiKey()` and `setApiKey()` functions

3. **`/vercel.json`** (UPDATED)
   - Added environment variable reference
   - Configured API routes

---

## Verifying Your Setup

### 1. Check Environment Variable

In Vercel Dashboard:
- Go to **Settings** → **Environment Variables**
- Confirm `ANTHROPIC_API_KEY` is listed
- Should be available for all environments

### 2. Test API Endpoint

After deployment, test the API:

```bash
# Replace YOUR_DOMAIN with your Vercel domain
curl -X POST https://YOUR_DOMAIN.vercel.app/api/claude \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-sonnet-4-6",
    "max_tokens": 100,
    "messages": [{"role": "user", "content": "Hello!"}]
  }'
```

Expected response:
```json
{
  "id": "msg_...",
  "type": "message",
  "role": "assistant",
  "content": [{"type": "text", "text": "Hello! How can I help you today?"}],
  ...
}
```

### 3. Test in Browser

1. Open your deployed app
2. Navigate to the Hub or any agent
3. Try generating content
4. Open browser DevTools → Network tab
5. You should see requests to `/api/claude` (not `api.anthropic.com`)

---

## Troubleshooting

### Error: "API key not configured"

**Problem**: `ANTHROPIC_API_KEY` not found in environment variables

**Solution**:
1. Verify the variable is added in Vercel Dashboard
2. Check spelling: `ANTHROPIC_API_KEY` (must match exactly)
3. Redeploy your application after adding the variable

### Error: "Method not allowed"

**Problem**: GET request to API endpoint (only POST allowed)

**Solution**: Ensure you're making POST requests to `/api/claude`

### Error: "Invalid request: messages array required"

**Problem**: Missing or invalid `messages` in request body

**Solution**: Check request format in `claude-service.js`

### API calls timing out

**Problem**: Vercel serverless function timeout (default 10s)

**Solution**:
- For long-running requests, use streaming mode
- Or increase timeout in `vercel.json`:
  ```json
  {
    "functions": {
      "api/claude.js": {
        "maxDuration": 60
      }
    }
  }
  ```

---

## Security Best Practices

✅ **DO:**
- Store API keys in Vercel environment variables
- Use server-side API proxy
- Never commit API keys to git
- Rotate API keys periodically
- Monitor API usage in Anthropic Console

❌ **DON'T:**
- Hardcode API keys in source code
- Expose API keys in client-side code
- Share API keys in public repositories
- Use same API key across multiple projects

---

## Deployment Checklist

Before deploying:

- [ ] `ANTHROPIC_API_KEY` added to Vercel environment variables
- [ ] Environment variable set for all environments (Production, Preview, Development)
- [ ] `/api/claude.js` committed to repository
- [ ] `claude-service.js` updated to use `/api/claude` endpoint
- [ ] `vercel.json` configured with environment variable reference
- [ ] Test deployment on Preview environment first
- [ ] Verify API calls working in browser DevTools
- [ ] Check Anthropic Console for API usage

---

## Cost Monitoring

**Important**: Monitor your Claude API usage to avoid unexpected costs.

1. Go to [Anthropic Console](https://console.anthropic.com/)
2. Navigate to **Usage & Billing**
3. Set up usage alerts
4. Monitor daily API costs

**Recommended**: Set up budget alerts in Anthropic Console to prevent overages.

---

## Agent Audit — Bi-Monthly "Stay Current" Research Run

Every 2 months, `api/cron-agent-audit.js` runs a real, live web-search-backed research pass over all 15 specialist agents (Rex, Ink, CRO Lab, Nova, Pat, Beeker, Chase, Pulse, Mex, Reel, Scout, Vera, Shield, Lock, Deck Maker), asking Claude to check each one's current approach against up-to-date (not training-data-stale) marketing best practices, security considerations, and platform/compliance rules — then writes the findings to Supabase so Scotty can surface them.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `ANTHROPIC_API_KEY` | Already required above — reused for the audit's Claude + web-search calls | ✅ Yes |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Already required above — the cron job writes with the service-role key, bypassing RLS | ✅ Yes |
| `CRON_SECRET` | Already used by `api/cron-auto-publish.js` — the same bearer token gates this endpoint too | ✅ Yes |

### Setup

1. Run `supabase-agent-audits.sql` in Supabase Dashboard → SQL Editor. This creates `agent_audit_runs` and `agent_audit_findings` — read-only for any signed-in user (it's meta-info about the product's own agents, not client data), writes only via the service-role key.
2. No new env vars if `ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `CRON_SECRET` are already set from earlier sections — this feature reuses all four.
3. Run `supabase-agent-audits.sql` again if you ran it before November 2026. It adds the `progress` and `finished_at` columns and the `running` status.
4. The Vercel Cron entry (`vercel.json`) fires at `*/10 6-8 1 */2 *`: every 10 minutes from 06:00 to 08:50 UTC on the 1st of every odd month (Jan, Mar, May, Jul, Sep, Nov). The first call of the window starts the audit and later calls finish it. Once it's done, the rest of the window does nothing. To run an audit now, call `/api/cron-agent-audit?force=1` with the cron secret.
5. Scotty (`web/scotty.html`) shows an "🛰️ Agent Audit" card in Mission Control whenever a run exists, with agent/flagged counts and a "View Report" button that opens the full per-agent findings (gaps, recommendations, security notes, sources).

**What this job deliberately does NOT do**: it never modifies any other agent's code, prompts, or behavior — it only produces a research report for a human to act on. Auto-patching production files from an unsupervised cron job would be a real safety regression, not a step toward genuine autonomy; consequential changes stay gated behind human review.

Each agent's research (web searches plus a written finding) gets up to 110 seconds. The first audit allowed 40 seconds and every agent timed out. Eight agents are researched in parallel per invocation, and each finding is saved as it lands.
- **Retries:** an agent whose research times out or is rate-limited is retried on the next invocation, up to 3 tries.
- **Recorded failures:** after the third try it's recorded with its `error` and `up_to_date: true`, so a failure is never mistaken for a "this agent needs work" flag.
- **Scotty's card** shows only finished audits.

---

## Scout — Monitored Competitors (Scheduled Change Detection)

Addresses a gap from the 2026 Agent Audit: Scout was fully on-demand — it could research a competitor when asked, but nothing tracked change over time the way a real competitive-intelligence platform (Crayon, Klue) does. `api/cron-competitor-watch.js` runs daily, fetches every user's actively-monitored competitor URLs, and flags when the page's title, meta description, or visible text content actually changes.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Already required above — the cron job writes with the service-role key | ✅ Yes |
| `CRON_SECRET` | Already used by the other cron jobs — same bearer token gates this endpoint too | ✅ Yes |

No paid API required — it fetches the tracked page's HTML directly and extracts `<title>`/meta description via regex (this project has no npm dependencies in `api/*.js`, so there's no DOM parser), plus a hash of the stripped visible text. A changed content hash means "the page's visible text is different than last time," not a diff of what changed — good enough to prompt a human to go look.

### Setup

1. Run `supabase-competitor-watch.sql` in Supabase Dashboard → SQL Editor. Creates `competitor_watches`, `competitor_snapshots`, and `competitor_changes` — owner-scoped via RLS.
2. No new env vars beyond what's already configured for the other cron jobs.
3. The Vercel Cron entry fires daily at `0 7 * * *` (07:00 UTC). **Note**: this is the third cron job in `vercel.json` — Vercel's Hobby plan allows only 2 cron jobs; a Pro plan (or higher) is needed for all three to run.
4. Add competitors to monitor from the new "📡 Monitored Competitors" panel in Competitive Intel (`web/agents/competitive-agent.html`) — track a specific page (pricing, homepage) rather than a whole site for the clearest signal.
5. Capped at 150 watches per run to stay inside Vercel's 60s function budget; the response includes a `truncated` flag if more active watches exist than one run could cover.

---

## Load Testing Agent — Simulated Traffic / Capacity Testing (Tools menu)

`api/cron-loadtest-tick.js` is a discrete-event simulation of concurrent site-generation traffic — virtual users, ramp/spike patterns, queue depth, latency percentiles, cost — used to stress-test capacity assumptions without ever calling a real AI provider for the bulk of the run (see that file's header for the exact safety boundary, and `api/_lib/loadtest-calibration.js` for the one optional real call it can make to calibrate against). It's entirely state in Supabase, advanced one step per invocation, because a Vercel function cannot hold a multi-day process open.

**This means the whole feature is only as alive as its cron job.** If a run shows "running" but every stat stays frozen, this is not the simulation failing — it means `cron-loadtest-tick` isn't actually ticking. `web/tools/load-testing.html`'s dashboard detects this itself (comparing `last_tick_at` against now) and shows a warning banner naming the same causes as below, but if you're diagnosing from the Vercel side directly, check in this order:

1. **Preview vs. Production.** Vercel Cron only fires against the **Production** deployment — never a Preview URL. If you're testing on a preview link (a branch deploy, a PR deploy), the tick will never run no matter how correctly everything else is configured. Test this feature on the actual production domain.
2. **`CRON_SECRET` is set** for all environments in Vercel — same bearer token every other cron job in this project already uses. `cron-loadtest-tick.js` refuses to run without it (returns 500) and rejects any request whose `Authorization` header doesn't match (401) — both are visible in that function's logs.
3. **The cron job is registered.** Project Settings → Cron Jobs in the Vercel dashboard should list `/api/cron-loadtest-tick` at `* * * * *`. If it's missing, the deployment that added it to `vercel.json` may not have reached Production yet — redeploy.
4. **Plan limits.** This project defines six cron jobs total (see `vercel.json`); Vercel's Hobby plan caps both the number of cron jobs and how frequently they can run (daily minimum) — a Pro plan or higher is needed for a 1-minute schedule to actually run every minute. Check Function Logs for `cron-loadtest-tick` for outright errors either way.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Already required above — the cron job reads/writes run state with the service-role key | ✅ Yes |
| `CRON_SECRET` | Already used by every other cron job in this project — same bearer token gates this endpoint too | ✅ Yes |
| `BUILTWITH_TOOL_PASSWORD` / `BUILTWITH_TOOL_SECRET` | Same password gate as the BuiltWith research tool — the Load Testing Agent lives behind it in the Tools menu | ✅ Yes |

### Setup

1. Run `supabase-load-testing.sql` in Supabase Dashboard → SQL Editor. Creates `load_test_runs`, `load_test_jobs`, `load_test_snapshots`. Safe to re-run (every statement is `IF NOT EXISTS`) — re-run it if a run ever fails to create with a Postgrest error naming a missing column, since this file has grown a couple of `ALTER TABLE` additions since it was first written.
2. No new env vars beyond `CRON_SECRET` and the BuiltWith-tool password gate, both already configured above.
3. The Vercel Cron entry fires every minute (`* * * * *`) — see the four diagnostic steps above if it doesn't appear to be running.
4. Open the Load Testing Agent from the Tools page (`/tools.html`), behind the same password as BuiltWith research.

---

## Autopilot — agents that do the work, repair themselves, and say what happened

SEO Autopilot (`/seo/autopilot.html`) picks a topic, writes the article, checks it and publishes it to the business's own website on the business's schedule. It asks for approval on the first two articles, then publishes on its own (the business can choose "always ask" or "on its own from the start"). `api/cron-autopilot.js` runs every 5 minutes and moves every piece of work forward one step at a time. Faults are repaired on their own (server errors and rate limits are retried with growing waits, a failed AI answer is asked again). A refused login pauses the work and asks the business to reconnect. Everything shows in **What happened** (`/inbox.html`), and anything that needs a person is also emailed.

| Variable Name | Description | Required |
|--------------|-------------|----------|
| `CONNECTIONS_ENCRYPTION_KEY` | Any long random string (32+ characters, e.g. `openssl rand -base64 48`). Encrypts each business's website logins (AES-256-GCM) before they are stored. **Without it, no connection can be saved.** Changing it later means every business has to reconnect. | ✅ Yes |
| `CRON_SECRET` | Same bearer token as the other cron jobs | ✅ Yes |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Already required above | ✅ Yes |
| `ANTHROPIC_API_KEY` | Already required above (writes the articles) | ✅ Yes |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | Already used for email. Sends "needs you" and "couldn't finish" alerts. Without them, alerts appear only in What happened. | Recommended |
| `APP_BASE_URL` | Your app's address (e.g. `https://app.audema.ai`), used for the link in alert emails | Recommended |
| `SHOPIFY_API_VERSION` | Shopify Admin API version (default `2025-01`) | Optional |

**The other agents on the same engine** (`/autopilot.html`): Analytics Brain writes a report on the business's real numbers, CRO Lab proposes A/B tests for its pages, and Social Studio drafts the next batch of posts. Each runs on its own days and repairs faults the same way. Each ends as a mission artifact the business approves from What happened. They always ask, because their work goes out to customers or makes claims about the business's numbers. These use `ANTHROPIC_API_KEY` and need `supabase-mission-artifacts.sql`.

**Background jobs now report too:** Blade area sweeps (finished, or paused by a Google Places quota), competitor-watch changes, scheduled posts that couldn't go out, and email-flow steps that couldn't send. Each shows in What happened (deduplicated so a repeating problem is one item) and is emailed when it needs the business.

### Setup

1. Run `supabase-autopilot.sql` in Supabase Dashboard → SQL Editor (it is also in `supabase-install-all.sql`). It creates `connections`, `autopilots`, `agent_jobs` and `activity_events`, with row-level security on and no browser policies: only the API reads them, so a browser never sees an encrypted login. It also lets `seo_articles` record where each article was published.
2. Add `CONNECTIONS_ENCRYPTION_KEY` (and `APP_BASE_URL`) in Vercel, then redeploy.
3. The cron runs at `1-59/5 * * * *`. Like the other frequent cron jobs here, it needs a Pro plan and fires only on the **Production** deployment.
4. A business connects its site under **Connections** (`/connections.html`). Each login is tested before it is saved:
   - **WordPress** (including GoDaddy Managed WordPress): username + an Application Password.
   - **Webflow**: a site API token with CMS read/write. The blog collection and its fields are found automatically.
   - **Shopify**: the store's `.myshopify.com` address + a custom app's Admin API token (`read_content`, `write_content`).
   - **Wix**: an API key with Wix Blog permission + the Site ID.
   - **GoDaddy Website Builder**: no publishing API exists, so each article is prepared ready to paste, and the business is told when one is ready.

---

## Settings and clients (selling Audema to other marketing clients)

Third-party keys and options are set on the admin **Settings** page (`/admin/settings.html`), not only in Vercel:
- **Platform defaults** are your keys, used by everyone.
- **Clients** are the businesses or agencies you sell Audema to. Add a client, put their users in it on the **Users** page (with one user as the client's **owner**), and set the client's own values. Examples: their own Anthropic key, Resend account and sender address, their own LinkedIn/Facebook/X/Google sign-in apps, R2 bucket, Places key.
- A client's owner can manage those values themselves at `/client-settings.html`.

When an agent needs a key, Audema uses the **client's own value**, then **your platform default**, then the **Vercel environment variable**. Every request runs with its signed-in user's client. Background work (autopilot jobs, scheduled posts, email flows, Blade sweeps, competitor watch, public scorecards, sign-ins) runs with the business owner's client. Values are encrypted with `CONNECTIONS_ENCRYPTION_KEY` and never shown again; admins see only the last four characters. Platform admins see clients' hints. Client owners never see your platform keys.

1. Run `supabase-workspaces.sql` (also in `supabase-install-all.sql`).
2. `CONNECTIONS_ENCRYPTION_KEY` must be set in Vercel; settings can't be saved without it.
3. Database settings switch on automatically on Vercel. Set `APP_SETTINGS_DB=off` to ignore them, or `APP_SETTINGS_DB=on` to use them elsewhere.
4. A change takes effect at once on the server that saved it, and within a minute everywhere else.

**These stay in Vercel only** (the app needs them to start, or they protect the whole platform): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `CRON_SECRET`, `CONNECTIONS_ENCRYPTION_KEY`, `UNSUBSCRIBE_SECRET`, `SCORECARD_SECRET`, `MCP_SECRET`, `STRIPE_*`, `RESEND_WEBHOOK_SECRET`, `OWNER_EMAIL`, the Webese and BuiltWith-tool secrets, and the credit-cost settings.

---

## Sign in with LinkedIn, Facebook, X and Google (each business's own accounts)

Businesses connect their own social accounts and Search Console under **Connections** by signing in. Audema then publishes the posts they approve and schedule through **their** accounts, and reads **their** search data. Tokens are stored encrypted (`CONNECTIONS_ENCRYPTION_KEY`), refreshed automatically, and a refused sign-in pauses the work and asks the business to sign in again.

Each network needs an app registered once by you (Audema's owner). For every app, add this **redirect URI** exactly: `https://<your app domain>/api/oauth` (it uses `APP_BASE_URL`).

| Network | Env vars | Where to create the app | Permissions to request |
|---|---|---|---|
| LinkedIn | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | linkedin.com/developers → Create app → Products: "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn" | `openid profile w_member_social` (posts as the signed-in member) |
| Facebook Pages | `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` (optional `FACEBOOK_GRAPH_VERSION`, default v21.0) | developers.facebook.com → Create app (Business) → Facebook Login for Business | `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`. **Meta App Review** is required before businesses other than your app's admins/testers can connect |
| Instagram | `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (optional `INSTAGRAM_GRAPH_VERSION`, default v21.0) | developers.facebook.com → your app → add the **Instagram** product → "API setup with Instagram login". Copy the *Instagram* app ID and secret, which differ from the Facebook app's | `instagram_business_basic`, `instagram_business_content_publish`. The account must be a Business or Creator account (no Facebook Page needed). Meta **App Review** is required before accounts other than the app's testers can connect |
| X | `X_CLIENT_ID`, `X_CLIENT_SECRET` | developer.x.com → Project → App → User authentication: OAuth 2.0, type "Web App" (confidential) | `tweet.read tweet.write users.read offline.access`. Posting needs an X API plan that allows writes |
| Google Search Console | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | console.cloud.google.com → enable "Google Search Console API" → OAuth consent screen → Credentials → OAuth client ID (Web application) | `webmasters.readonly`. Google verification of the consent screen is needed before it leaves "testing" mode (100 test users) |

Until a network's env vars are set, its button shows "not set up yet". The older deployment-wide tokens (`META_PAGE_ACCESS_TOKEN`, `LINKEDIN_ACCESS_TOKEN`, `TWITTER_USER_ACCESS_TOKEN`…) still work as a fallback for posts whose business hasn't signed in.

**Search report** (`/autopilot.html`): once a business signs in to Search Console, a weekly report reads its own search data. It shows clicks and positions against the previous 28 days and how each article Audema published is doing. It adds searches the site nearly ranks for (positions 8–20, with real impressions) to SEO Autopilot's plan, which writes those first. When a published article slips 3+ places, SEO Autopilot rewrites it and asks before updating the live post in place. Run `supabase-autopilot.sql` again for the `search_snapshots` table and the new `seo_articles` / `seo_topics` columns.

**Site fixes** (`/autopilot.html`): checks the business's live pages for missing or weak titles, meta descriptions and image alt text. It writes fixes from each page's own words (alt text from looking at the image) and drops any fix that adds a figure the page doesn't state. The business ticks or edits each fix, then it applies them where the platform allows:
- **WordPress:** alt text, plus titles and descriptions when the site uses Rank Math.
- **Shopify:** pages, blog posts and products, and product image alt text. The custom app needs `write_products` as well as `write_content`.
- **Webflow:** static pages. The site token needs "Pages: read and write".
- **Everything else** is handed over ready to paste.

**Nancy, Pat and the Deck Maker on autopilot** (`/autopilot.html`):
- **Nancy's week.** After the first week is made with Nancy on her page (that's where she learns the brand), every following week is made on schedule. The autopilot calls her own plan and image code server-side, one day at a time, then the week waits for approval. Approving posts one a day through the business's signed-in accounts. It needs R2 image hosting (`R2_*`); without it the week stops and says so.
- **Pat's campaign.** Drafted with every check Pat's page runs, then approved in What happened. With "send it when I approve" on, it goes to the subscribed contacts with the audience tags through Pat's own send path: suppression, daily quota, compliance footer and unsubscribe link. A full daily quota carries on the next day, and nobody is emailed twice.
- **Deck Maker.** A monthly marketing review deck built only from the business's real numbers. Lines with figures not in the data are removed. "Open in Deck Maker" turns it into the PowerPoint.

**Instagram images:** Instagram only accepts a JPEG at a public web address. Nancy's images are PNG and are often stored inside the post itself. At publish time, Audema converts PNG to JPEG, hosts it on R2 (`R2_*`, with `R2_PUBLIC_BASE_URL`), and keeps that address on the post. Without R2 the post fails with "Image hosting (R2) isn't set up". Nancy's designed-template (SVG) images can't be converted, and those posts say so.

**Not yet:** images on LinkedIn and X posts (they go out as text, and the business is told); TikTok sign-in; posting to a LinkedIn Company Page (needs LinkedIn's Community Management API approval).

---

## Additional Resources

- [Vercel Environment Variables Docs](https://vercel.com/docs/concepts/projects/environment-variables)
- [Anthropic API Documentation](https://docs.anthropic.com/)
- [Vercel Serverless Functions](https://vercel.com/docs/concepts/functions/serverless-functions)

---

**Last Updated**: March 15, 2026
**Deployed by**: Claude (AI Assistant)
**Session**: https://claude.ai/code

## Failure alerts

Failures across the whole product are recorded in `system_failures`, grouped by
cause, and shown at `/admin/failures.html`. Two optional environment variables
control who is emailed when one is new or still going an hour later:

| Variable | Purpose |
|---|---|
| `FAILURE_ALERT_EMAILS` | Comma-separated addresses to alert instead of the admin accounts — an on-call alias or a ticketing inbox. Leave unset to email every account with the `admin` or `super_admin` role. |
| `APP_URL` | Used for the "open the failures console" link in the alert. Defaults to `https://audema.com`. |

Alerts are sent through the `RESEND_API_KEY` / `RESEND_FROM_EMAIL` already
configured for outbound mail. Without those, incidents are still recorded and
still visible in the console — the deployment log says plainly that no alert
was sent, rather than a silent no-op looking like a delivered alert.

Run `supabase-system-failures.sql` (or `supabase-install-all.sql`, which
contains it) before this does anything.
