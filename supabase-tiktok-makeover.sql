-- Audema TikTok SiteFlip Studio — episodes of "fixing the worst [niche] websites
-- in [city]" and the businesses featured in each.
-- Run this in: Supabase Dashboard → SQL Editor → New query → Run
-- Requires: the base schema already run (auth.users, uuid_generate_v4()).
--
-- One campaign is one episode: a city + niche, the three worst local sites we
-- found, the 60-second script, the rendered 9:16 video and the TikTok post.
-- Each campaign has up to three targets: the featured businesses, with the
-- audit numbers behind the roast, the before/after recordings and the
-- zero-pitch DM that goes to them once the episode is live.
--
-- Same owner-scoped RLS pattern as video_generations and the rest of the
-- per-account tables. The API writes with the service role (which bypasses
-- RLS) after checking ownership itself; the browser reads and edits its own
-- rows through these policies.

-- ── Campaigns (episodes) ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tiktok_makeover_campaigns (
  id              UUID        DEFAULT uuid_generate_v4() PRIMARY KEY,
  user_id         UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  title           TEXT        NOT NULL DEFAULT '',
  city            TEXT        NOT NULL DEFAULT '',
  niche           TEXT        NOT NULL DEFAULT '',

  -- draft          — created, nothing found yet
  -- auditing       — sites found and audited; the script is being written
  -- ready_to_render— a script exists and is ready for voiceover + video
  -- rendering      — queued with, or being rendered by, the render worker
  -- ready_to_post  — the MP4 exists and is waiting to be published
  -- published      — pushed to TikTok (and any cross-posts)
  -- failed         — the last step failed; script_json.render / .publish say why
  status          TEXT        NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'auditing', 'ready_to_render', 'rendering',
                                      'ready_to_post', 'published', 'failed')),

  video_url       TEXT,
  -- The 5-beat script, caption, hashtags, @tags, voiceover urls and the
  -- render/publish state. Shape: see api/_lib/tiktok-makeover/script.js.
  script_json     JSONB,
  tiktok_post_url TEXT,

  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tiktok_makeover_campaigns_user
  ON tiktok_makeover_campaigns (user_id, created_at DESC);
-- The render worker's queue: campaigns waiting to be rendered, oldest first.
CREATE INDEX IF NOT EXISTS idx_tiktok_makeover_campaigns_queue
  ON tiktok_makeover_campaigns (updated_at) WHERE status = 'rendering';

-- ── Featured businesses ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tiktok_makeover_targets (
  id                   UUID        DEFAULT uuid_generate_v4() PRIMARY KEY,
  campaign_id          UUID        NOT NULL REFERENCES tiktok_makeover_campaigns(id) ON DELETE CASCADE,

  business_name        TEXT        NOT NULL,
  website_url          TEXT        NOT NULL,
  -- The Webese.ai redesign this episode reveals. Editable in the studio.
  webese_preview_url   TEXT,

  -- Where to send the DM. Handles are stored without the leading @.
  instagram_handle     TEXT,
  facebook_url         TEXT,
  tiktok_handle        TEXT,

  -- Higher is healthier: 0–100. The three LOWEST in a city are the episode.
  audit_score          INTEGER     NOT NULL DEFAULT 0,
  load_time_ms         INTEGER     NOT NULL DEFAULT 0,
  -- [{ code, label, severity, detail }] — the red pills on the card.
  mobile_issues        JSONB       NOT NULL DEFAULT '[]'::jsonb,

  before_recording_url TEXT,
  after_recording_url  TEXT,

  dm_status            TEXT        NOT NULL DEFAULT 'pending'
                         CHECK (dm_status IN ('pending', 'copied', 'sent')),
  -- Carries a literal {post_url} until the episode is live; see publish.js.
  dm_message           TEXT        NOT NULL DEFAULT '',

  -- 1 = the worst of the three, the first roast in the video.
  rank                 INTEGER     NOT NULL CHECK (rank BETWEEN 1 AND 3),

  created_at           TIMESTAMPTZ DEFAULT NOW(),

  UNIQUE (campaign_id, rank)
);

CREATE INDEX IF NOT EXISTS idx_tiktok_makeover_targets_campaign
  ON tiktok_makeover_targets (campaign_id, rank);

-- ── updated_at ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION touch_tiktok_makeover_campaigns()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tiktok_makeover_campaigns_touch ON tiktok_makeover_campaigns;
CREATE TRIGGER trg_tiktok_makeover_campaigns_touch
  BEFORE UPDATE ON tiktok_makeover_campaigns
  FOR EACH ROW EXECUTE FUNCTION touch_tiktok_makeover_campaigns();

-- ── Row-Level Security ──────────────────────────────────────────────────────
ALTER TABLE tiktok_makeover_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiktok_makeover_targets   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tiktok_makeover_campaigns_owner_all" ON tiktok_makeover_campaigns;
CREATE POLICY "tiktok_makeover_campaigns_owner_all" ON tiktok_makeover_campaigns
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- A target belongs to whoever owns its campaign. The subquery reads the
-- campaigns table, whose own policy is a plain column check, so there is no
-- recursion between the two.
DROP POLICY IF EXISTS "tiktok_makeover_targets_owner_all" ON tiktok_makeover_targets;
CREATE POLICY "tiktok_makeover_targets_owner_all" ON tiktok_makeover_targets
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM tiktok_makeover_campaigns c
      WHERE c.id = tiktok_makeover_targets.campaign_id AND c.user_id = auth.uid()
    )
  ) WITH CHECK (
    EXISTS (
      SELECT 1 FROM tiktok_makeover_campaigns c
      WHERE c.id = tiktok_makeover_targets.campaign_id AND c.user_id = auth.uid()
    )
  );
