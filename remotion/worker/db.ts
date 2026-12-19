/**
 * Supabase REST access for the worker (service role). Only the handful of
 * calls the render job needs.
 */

import type { WorkerConfig } from './config';

export interface Campaign {
  id: string;
  user_id: string;
  title: string;
  city: string;
  niche: string;
  status: string;
  video_url: string | null;
  script_json: ScriptJson | null;
  tiktok_post_url: string | null;
}

export interface ScriptJson {
  beats?: Array<{
    id: string;
    start?: number;
    end?: number;
    voiceover?: string;
    on_screen?: string;
    callouts?: string[];
    audio_url?: string | null;
  }>;
  render?: RenderState;
  [key: string]: unknown;
}

export interface RenderState {
  state?: 'queued' | 'capturing' | 'rendering' | 'done' | 'failed';
  mode?: string;
  voiceover?: string;
  requested_at?: string;
  started_at?: string;
  heartbeat_at?: string;
  finished_at?: string;
  worker?: string;
  progress?: number;
  step?: string;
  error?: string | null;
  [key: string]: unknown;
}

export interface Target {
  id: string;
  campaign_id: string;
  business_name: string;
  website_url: string;
  webese_preview_url: string | null;
  audit_score: number;
  load_time_ms: number;
  mobile_issues: Array<{ label?: string }> | null;
  before_recording_url: string | null;
  after_recording_url: string | null;
  rank: number;
}

export class Db {
  constructor(private readonly cfg: WorkerConfig) {}

  private async call<T>(method: string, pathAndQuery: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.cfg.supabaseUrl}/rest/v1${pathAndQuery}`, {
      method,
      headers: {
        apikey: this.cfg.serviceKey,
        Authorization: `Bearer ${this.cfg.serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : text.slice(0, 200);
      throw new Error(`Supabase ${method} ${pathAndQuery.split('?')[0]} failed (${res.status}): ${msg}`);
    }
    return data as T;
  }

  /** Campaigns waiting for a worker, plus any whose worker stopped reporting. Oldest first. */
  async listRenderable(): Promise<Campaign[]> {
    const rows = await this.call<Campaign[]>('GET', '/tiktok_makeover_campaigns?status=eq.rendering&select=*&order=updated_at.asc&limit=25');
    const now = Date.now();
    return rows.filter((c) => {
      const r = c.script_json?.render;
      if (!r) return false;
      if (r.state === 'queued') return true;
      if (r.state === 'capturing' || r.state === 'rendering') {
        const beat = Date.parse(r.heartbeat_at ?? r.started_at ?? '') || 0;
        return now - beat > this.cfg.staleMs;
      }
      return false;
    });
  }

  async getCampaign(id: string): Promise<Campaign | null> {
    const rows = await this.call<Campaign[]>('GET', `/tiktok_makeover_campaigns?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
    return rows[0] ?? null;
  }

  /**
   * Claim a job. The PATCH only matches while the render is still in the state
   * we read it in, so two workers racing for one job cannot both win.
   */
  async claim(c: Campaign, script: ScriptJson): Promise<Campaign | null> {
    const seen = c.script_json?.render?.state ?? 'queued';
    const rows = await this.call<Campaign[]>(
      'PATCH',
      `/tiktok_makeover_campaigns?id=eq.${c.id}&status=eq.rendering&script_json->render->>state=eq.${seen}`,
      { script_json: script },
    );
    return rows[0] ?? null;
  }

  async updateCampaign(id: string, fields: Partial<Pick<Campaign, 'status' | 'video_url' | 'script_json'>>): Promise<void> {
    await this.call('PATCH', `/tiktok_makeover_campaigns?id=eq.${id}`, fields);
  }

  async getTargets(campaignId: string): Promise<Target[]> {
    return this.call<Target[]>('GET', `/tiktok_makeover_targets?campaign_id=eq.${campaignId}&select=*&order=rank.asc`);
  }

  async updateTarget(id: string, fields: Partial<Pick<Target, 'before_recording_url' | 'after_recording_url'>>): Promise<void> {
    await this.call('PATCH', `/tiktok_makeover_targets?id=eq.${id}`, fields);
  }
}
