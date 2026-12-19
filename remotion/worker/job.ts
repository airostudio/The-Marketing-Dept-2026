/**
 * One episode, start to finish:
 *
 *   claim the job → record each site (BEFORE) and its Webese.ai preview (AFTER)
 *   → upload the recordings → render the 9:16 MP4 → upload it → flip the
 *   episode to 'ready_to_post'.
 *
 * Progress is written back to script_json.render as it goes (state, step,
 * progress, heartbeat_at), which is what the studio's render tracker shows and
 * what lets a second worker tell a stuck job from a slow one.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'playwright';
import { launchBrowser, recordSite } from './capture';
import type { WorkerConfig } from './config';
import type { Campaign, Db, RenderState, ScriptJson, Target } from './db';
import { buildProps } from './props';
import { render } from './render';
import type { Storage } from './storage';

export interface JobOptions {
  /** Record the BEFORE sites again even if a recording already exists. */
  recapture?: boolean;
  log?: (line: string) => void;
}

export class JobRunner {
  private browser: Browser | null = null;

  constructor(
    private readonly cfg: WorkerConfig,
    private readonly db: Db,
    private readonly storage: Storage,
  ) {}

  async close(): Promise<void> {
    if (this.browser) await this.browser.close().catch(() => undefined);
    this.browser = null;
  }

  /** Try to claim and run one campaign. Returns false when another worker got there first. */
  async run(candidate: Campaign, opts: JobOptions = {}): Promise<boolean> {
    const log = opts.log ?? (() => undefined);
    const now = new Date().toISOString();
    const script: ScriptJson = { ...(candidate.script_json ?? {}) };
    const render0: RenderState = { ...(script.render ?? {}) };
    script.render = { ...render0, state: 'capturing', step: 'Starting', progress: 0, started_at: now, heartbeat_at: now, worker: this.cfg.workerName, error: null };

    const claimed = await this.db.claim(candidate, script);
    if (!claimed) return false;
    let current: ScriptJson = claimed.script_json ?? script;

    const progress = async (patch: Partial<RenderState>): Promise<void> => {
      current = { ...current, render: { ...(current.render ?? {}), ...patch, heartbeat_at: new Date().toISOString() } };
      await this.db.updateCampaign(claimed.id, { script_json: current });
    };

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'siteflip-capture-'));
    try {
      const targets = await this.db.getTargets(claimed.id);
      if (targets.length !== 3) throw new Error(`The episode needs 3 featured sites; it has ${targets.length}.`);

      // ── 1. Recordings ────────────────────────────────────────────────────────
      const total = targets.length * 2;
      let done = 0;
      const stamp = Date.now();

      for (const target of targets) {
        await this.captureTarget(claimed, target, workDir, stamp, opts, async (step) => {
          log(step);
          await progress({ state: 'capturing', step, progress: Math.round((done / total) * 30) / 100 });
        }, () => { done += 1; });
      }

      // ── 2. Render ────────────────────────────────────────────────────────────
      const fresh = await this.db.getTargets(claimed.id);
      const props = buildProps({ ...claimed, script_json: current }, fresh);
      log(`Rendering (${this.cfg.mode})…`);
      await progress({ state: 'rendering', step: `Rendering the video (${this.cfg.mode})`, progress: 0.3 });

      let lastReported = 0;
      const mp4 = await render(this.cfg, props, (fraction) => {
        const pct = 0.3 + fraction * 0.65;
        if (pct - lastReported >= 0.03) {
          lastReported = pct;
          void progress({ state: 'rendering', step: `Rendering the video (${this.cfg.mode})`, progress: Math.round(pct * 100) / 100 });
        }
      });

      // ── 3. Store and hand back ───────────────────────────────────────────────
      await progress({ state: 'rendering', step: 'Uploading the video', progress: 0.96 });
      const key = `tiktok-makeover/${claimed.user_id}/${claimed.id}/episode-${stamp}.mp4`;
      const videoUrl = await this.storage.put(key, mp4, 'video/mp4');
      log(`Uploaded ${(mp4.length / 1048576).toFixed(1)} MB → ${videoUrl}`);

      current = {
        ...current,
        render: { ...(current.render ?? {}), state: 'done', step: 'Done', progress: 1, finished_at: new Date().toISOString(), heartbeat_at: new Date().toISOString(), error: null },
      };
      await this.db.updateCampaign(claimed.id, { status: 'ready_to_post', video_url: videoUrl, script_json: current });
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      log(`FAILED: ${message}`);
      current = {
        ...current,
        render: { ...(current.render ?? {}), state: 'failed', step: 'Failed', error: message.slice(0, 500), finished_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() },
      };
      await this.db.updateCampaign(claimed.id, { status: 'failed', script_json: current }).catch(() => undefined);
      return true;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  }

  private async captureTarget(
    campaign: Campaign,
    target: Target,
    workDir: string,
    stamp: number,
    opts: JobOptions,
    report: (step: string) => Promise<void>,
    tick: () => void,
  ): Promise<void> {
    const prefix = `tiktok-makeover/${campaign.user_id}/${campaign.id}`;
    const jobs: Array<{ kind: 'before' | 'after'; url: string | null; existing: string | null }> = [
      { kind: 'before', url: target.website_url, existing: target.before_recording_url },
      // The preview link may have been edited since last time, so AFTER is always re-recorded.
      { kind: 'after', url: target.webese_preview_url, existing: null },
    ];

    for (const j of jobs) {
      if (!j.url) throw new Error(`${target.business_name} has no ${j.kind === 'after' ? 'Webese.ai preview' : 'website'} link.`);
      if (j.kind === 'before' && j.existing && !opts.recapture) {
        tick();
        continue;
      }
      await report(`Recording ${j.kind === 'before' ? 'the live site' : 'the Webese.ai redesign'} for #${target.rank} ${target.business_name}`);
      this.browser ??= await launchBrowser(this.cfg);
      const name = `${j.kind}-${target.rank}`;
      const rec = await recordSite(this.browser, j.url, workDir, name);
      const url = await this.storage.put(`${prefix}/${name}-${stamp}.webm`, await fs.readFile(rec.file), 'video/webm');
      await this.db.updateTarget(target.id, j.kind === 'before' ? { before_recording_url: url } : { after_recording_url: url });
      tick();
    }
  }
}

/** A short stable id for log lines. */
export function shortId(id: string): string {
  return crypto.createHash('sha1').update(id).digest('hex').slice(0, 6);
}
