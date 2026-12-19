/**
 * Pure-logic tests for the composition's timeline, the campaign → props
 * mapping, the SSRF guard and the worker config. No browser, no network.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { DEFAULT_PROPS } from '../Root';
import { BEAT_WINDOWS, DURATION_FRAMES, FPS, layoutBeats, timeWords } from '../timeline';
import { BEAT_IDS, type Beat } from '../types';
import { ConfigError, loadConfig } from '../worker/config';
import type { Campaign, Target } from '../worker/db';
import { buildProps, domainOf } from '../worker/props';
import { isBlockedAddress, isPublicUrl } from '../worker/urlguard';

let failures = 0;
function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  PASS  ${label}`))
    .catch((e: unknown) => {
      failures += 1;
      console.log(`  FAIL  ${label}\n        ${e instanceof Error ? e.message : String(e)}`);
    });
}

(async () => {
  console.log('\n──── timeline ────');
  await check('the video is exactly 60 seconds at 30 fps in 1800 frames', () => {
    assert.equal(FPS, 30);
    assert.equal(DURATION_FRAMES, 1800);
  });
  await check('the five beat windows tile 0–60 s with no gap and no overlap', () => {
    let at = 0;
    for (const id of BEAT_IDS) {
      assert.equal(BEAT_WINDOWS[id].start, at, `${id} starts where the last one ended`);
      at = BEAT_WINDOWS[id].end;
    }
    assert.equal(at, 60);
  });
  await check('layout uses the fixed windows even when the script carries different seconds', () => {
    const skewed: Beat[] = DEFAULT_PROPS.beats.map((b) => ({ ...b, start: 0, end: 90 }));
    const laid = layoutBeats(skewed);
    assert.equal(laid.length, 5);
    assert.equal(laid[1]?.from, 4 * FPS);
    assert.equal(laid[1]?.duration, 16 * FPS);
    assert.equal((laid[4]?.from ?? 0) + (laid[4]?.duration ?? 0), DURATION_FRAMES);
  });
  await check('a missing beat is skipped, not a crash', () => {
    assert.equal(layoutBeats(DEFAULT_PROPS.beats.filter((b) => b.id !== 'site2')).length, 4);
  });
  await check('words are spread across their beat, in order, never past it', () => {
    for (const laid of layoutBeats(DEFAULT_PROPS.beats)) {
      const words = timeWords(laid);
      let prev = laid.from;
      for (const w of words) {
        assert.ok(w.from >= prev, 'words do not go backwards');
        assert.ok(w.to > w.from, 'every word lasts at least a frame');
        assert.ok(w.to <= laid.from + laid.duration, 'no word runs into the next beat');
        prev = w.from;
      }
    }
  });
  await check('caption chunk ids are unique across beats (regression: chunks used to restart at 0 per beat and merged words from different beats)', () => {
    const all = layoutBeats(DEFAULT_PROPS.beats).flatMap((l) => timeWords(l));
    const spans = new Map<string, { beat: string; min: number; max: number }>();
    for (const w of all) {
      const beat = w.chunk.split(':')[0] as string;
      const s = spans.get(w.chunk);
      if (!s) spans.set(w.chunk, { beat, min: w.from, max: w.to });
      else {
        assert.equal(s.beat, beat, 'one chunk never mixes beats');
        s.max = Math.max(s.max, w.to);
      }
    }
    assert.ok(spans.size > 5);
    assert.ok([...spans.keys()].every((k) => /^(hook|site[123]|cta):\d+$/.test(k)));
  });
  await check('a long word takes longer than a short one', () => {
    const laid = layoutBeats([{ id: 'site1', start: 4, end: 20, voiceover: 'a extraordinarily', on_screen: '', callouts: [] }])[0];
    const [short, long] = timeWords(laid!);
    assert.ok(long!.to - long!.from > short!.to - short!.from);
  });

  console.log('\n──── campaign → props ────');
  const script = {
    beats: DEFAULT_PROPS.beats.map((b) => ({ ...b, audio_url: b.id === 'hook' ? 'https://cdn.example/vo-hook.mp3' : null })),
  };
  const campaign = { id: 'c1', user_id: 'u1', title: 't', city: 'Austin', niche: 'plumbers', status: 'rendering', video_url: null, script_json: script, tiktok_post_url: null } as unknown as Campaign;
  const target = (rank: number): Target => ({
    id: `t${rank}`, campaign_id: 'c1', business_name: `Biz ${rank}`, website_url: `https://www.biz${rank}.com/path`, webese_preview_url: `https://preview.webese.ai/${rank}`,
    audit_score: 20 + rank, load_time_ms: 4000 + rank, mobile_issues: [{ label: 'Slow' }, { label: '' }, {}], before_recording_url: 'https://cdn/b.webm', after_recording_url: null, rank,
  });
  await check('props carry the beats, the voiceover urls and the three sites in rank order', () => {
    const p = buildProps(campaign, [target(3), target(1), target(2)]);
    assert.equal(p.beats.length, 5);
    assert.equal(p.beats[0]?.audio_url, 'https://cdn.example/vo-hook.mp3');
    assert.deepEqual(p.sites.map((s) => s.businessName), ['Biz 1', 'Biz 2', 'Biz 3']);
    assert.equal(p.sites[0]?.domain, 'biz1.com');
    assert.deepEqual(p.sites[0]?.issues, ['Slow'], 'blank issue labels are dropped');
    assert.equal(p.sites[0]?.beforeUrl, 'https://cdn/b.webm');
  });
  await check('a script missing a beat, or an episode without 3 sites, is an error not a half-built video', () => {
    assert.throws(() => buildProps({ ...campaign, script_json: { beats: script.beats.filter((b) => b.id !== 'cta') } } as Campaign, [target(1), target(2), target(3)]), /"cta"/);
    assert.throws(() => buildProps(campaign, [target(1), target(2)]), /3 featured sites/);
    assert.throws(() => buildProps({ ...campaign, script_json: null }, [target(1), target(2), target(3)]), /no script/);
  });
  await check('domainOf strips www and survives junk', () => {
    assert.equal(domainOf('https://www.Example.com/x'), 'example.com');
    assert.equal(domainOf('not a url'), 'not a url');
  });

  console.log('\n──── only public sites are recorded ────');
  await check('private, loopback, link-local and metadata addresses are blocked, including v4-mapped v6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1']) {
      assert.equal(isBlockedAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(isBlockedAddress(ip), false, ip);
  });
  await check('URLs: wrong scheme, credentials, literal private IPs and nonsense are refused', async () => {
    for (const u of ['file:///etc/passwd', 'ftp://example.com', 'http://user:pw@example.com', 'http://127.0.0.1:8080/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'nope']) {
      assert.equal((await isPublicUrl(u)).ok, false, u);
    }
    assert.equal((await isPublicUrl('http://8.8.8.8/')).ok, true);
  });

  console.log('\n──── worker config ────');
  const base = { SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'k', R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET_NAME: 'd', R2_PUBLIC_BASE_URL: 'https://cdn.example.com/' };
  await check('a missing variable is named, not a stack trace', () => {
    try {
      loadConfig({ ...base, R2_BUCKET_NAME: '' } as NodeJS.ProcessEnv, false);
      assert.fail('should have thrown');
    } catch (e) {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual((e as ConfigError).missing, ['R2_BUCKET_NAME']);
    }
  });
  await check('trailing slashes are trimmed and local rendering is the default', () => {
    const c = loadConfig(base as NodeJS.ProcessEnv, false);
    assert.equal(c.supabaseUrl, 'https://x.supabase.co');
    assert.equal(c.r2.publicBaseUrl, 'https://cdn.example.com');
    assert.equal(c.mode, 'local');
    assert.equal(c.lambda, null);
  });
  await check('Lambda needs all three variables; two of three is an error, all three switches mode', () => {
    assert.throws(() => loadConfig({ ...base, REMOTION_AWS_REGION: 'us-east-1' } as NodeJS.ProcessEnv, false), /half configured/);
    const c = loadConfig({ ...base, REMOTION_AWS_REGION: 'us-east-1', REMOTION_LAMBDA_FUNCTION_NAME: 'fn', REMOTION_LAMBDA_SERVE_URL: 'https://s3/site' } as NodeJS.ProcessEnv, false);
    assert.equal(c.mode, 'lambda');
    assert.equal(c.lambda?.functionName, 'fn');
  });

  console.log(failures ? `\n${failures} FAILED` : '\nALL ASSERTIONS PASSED');
  process.exit(failures ? 1 : 0);
})();
