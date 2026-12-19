/**
 * Playwright capture runner: record a phone-sized scroll of a website.
 *
 * Each recording is ~8 seconds of the page as a phone sees it — load, settle,
 * then a smooth scroll down — saved as WebM. The composition plays it inside
 * a phone frame (BEFORE: the live site, AFTER: the Webese.ai redesign).
 *
 * The viewport is 560×1060 at 1×: Playwright records at viewport size and
 * never upscales, so a bigger viewport is the only way to a sharper clip, and
 * 560 is still under every mobile breakpoint that matters.
 */

import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import type { WorkerConfig } from './config';
import { createHostVerdicts, isPublicUrl } from './urlguard';

export const VIEWPORT = { width: 560, height: 1060 } as const;
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
/** Total length of a recording, from the moment the context opens. */
const RECORD_MS = 8000;

export interface Recording {
  file: string;
  /** How long the page took to reach `load`, ms (null if it never did within the wait). */
  loadMs: number | null;
}

export async function launchBrowser(cfg: WorkerConfig): Promise<Browser> {
  return chromium.launch({
    headless: true,
    executablePath: cfg.browserExecutable,
    args: cfg.noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });
}

/**
 * Smooth scroll with requestAnimationFrame, so the recording is fluid rather
 * than stepped. Kept as a string, not a function: Playwright serialises a
 * function's source into the page, and transpilers (esbuild/tsx) inject helper
 * calls such as __name() into function bodies that do not exist there.
 */
const SCROLL_SCRIPT = `async (durationMs) => {
  const max = Math.min(document.documentElement.scrollHeight - window.innerHeight, 5000);
  if (max <= 0) { await new Promise((r) => setTimeout(r, durationMs)); return; }
  const hold = Math.min(900, durationMs * 0.15);
  await new Promise((r) => setTimeout(r, hold));
  const start = performance.now();
  const span = durationMs - hold;
  await new Promise((resolve) => {
    const step = (now) => {
      const t = Math.min(1, (now - start) / span);
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      window.scrollTo(0, max * eased);
      if (t < 1) requestAnimationFrame(step); else resolve();
    };
    requestAnimationFrame(step);
  });
}`;

/** Click the usual "accept" button on a cookie banner, if there is one. Best effort, never throws. */
async function dismissBanners(page: import('playwright').Page): Promise<void> {
  try {
    const button = page
      .locator('button, a[role="button"], [role="button"]')
      .filter({ hasText: /^\s*(accept( all)?( cookies)?|i agree|agree|got it|allow all|ok|okay)\s*$/i })
      .first();
    if (await button.isVisible({ timeout: 600 })) await button.click({ timeout: 1000 });
  } catch {
    /* no banner */
  }
}

/**
 * Record one site.
 *
 * @param browser  a launched browser (reused across recordings)
 * @param url      an http(s) URL; checked here too, whatever the caller already did
 * @param outDir   an existing directory for the WebM
 * @param name     file stem
 * @param opts     `allowPrivateHosts` exists for tests and local fixtures only. It is a
 *                 code-level switch: the render job never sets it, and nothing read from
 *                 a database row or the environment can.
 */
export async function recordSite(
  browser: Browser,
  url: string,
  outDir: string,
  name: string,
  opts: { allowPrivateHosts?: boolean } = {},
): Promise<Recording> {
  const guard = opts.allowPrivateHosts ? { ok: true as const } : await isPublicUrl(url);
  if (!guard.ok) throw new Error(`Refusing to record ${url}: ${guard.reason}`);

  const verdict = opts.allowPrivateHosts ? async () => true : createHostVerdicts();
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    userAgent: MOBILE_UA,
    locale: 'en-US',
    recordVideo: { dir: outDir, size: VIEWPORT },
  });

  // Every request the page makes — the page itself, redirects, scripts, images —
  // is vetted, so a public page cannot pull the browser into a private address.
  await context.route('**/*', async (route) => {
    if (await verdict(route.request().url())) await route.continue();
    else await route.abort('blockedbyclient');
  });

  const page = await context.newPage();
  const startedAt = Date.now();
  let loadMs: number | null = null;
  let failure: unknown = null;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    try {
      await page.waitForLoadState('load', { timeout: 6000 });
      loadMs = Date.now() - startedAt;
    } catch {
      /* a slow page is the point — carry on and record what is there */
    }
    await dismissBanners(page);

    const remaining = Math.max(3500, RECORD_MS - (Date.now() - startedAt));
    await page.evaluate(`(${SCROLL_SCRIPT})(${Math.round(remaining)})`);
  } catch (e) {
    failure = e;
  }

  // The video file is only finished once the context closes, and even then it
  // is written asynchronously: saveAs() waits until it is complete.
  const video = page.video();
  await context.close();
  if (failure) {
    await video?.delete().catch(() => undefined);
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
  if (!video) throw new Error('Playwright produced no recording.');
  const file = path.join(outDir, `${name}.webm`);
  await video.saveAs(file);
  await video.delete().catch(() => undefined);
  return { file, loadMs };
}
