/**
 * Rendering the composition to an MP4 — on this machine, or on Remotion Lambda.
 *
 * Local needs Chromium + ffmpeg, both of which Remotion downloads/bundles on
 * first use (or BROWSER_EXECUTABLE points it at an installed Chromium).
 * Lambda renders in parallel on AWS and is the fast path for a worker that is
 * itself small (Cloud Run, a cheap VM): the captures still happen here, only
 * the frame rendering moves.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import type { WorkerConfig } from './config';
import type { MakeoverProps } from '../types';

export const COMPOSITION_ID = 'TikTokMakeover';

let bundling: Promise<string> | null = null;

/** Bundle the composition once per process. */
function serveUrl(): Promise<string> {
  if (!bundling) {
    bundling = bundle({ entryPoint: path.resolve(__dirname, '..', 'index.ts') }).catch((e) => {
      bundling = null;
      throw e;
    });
  }
  return bundling;
}

export async function renderLocal(
  cfg: WorkerConfig,
  props: MakeoverProps,
  onProgress: (fraction: number) => void,
  opts: { frameRange?: [number, number] } = {},
): Promise<Buffer> {
  const url = await serveUrl();
  const inputProps = props as unknown as Record<string, unknown>;
  const chromiumOptions = {};
  const composition = await selectComposition({
    serveUrl: url,
    id: COMPOSITION_ID,
    inputProps,
    browserExecutable: cfg.browserExecutable ?? null,
    chromiumOptions,
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'siteflip-render-'));
  const out = path.join(dir, 'episode.mp4');
  try {
    await renderMedia({
      composition,
      serveUrl: url,
      codec: 'h264',
      outputLocation: out,
      inputProps,
      ...(opts.frameRange ? { frameRange: opts.frameRange } : {}),
      crf: 18,
      pixelFormat: 'yuv420p',
      browserExecutable: cfg.browserExecutable ?? null,
      chromiumOptions,
      // Remote recordings are extracted frame by frame; give each a generous wait.
      timeoutInMilliseconds: 120_000,
      onProgress: ({ progress }) => onProgress(progress),
    });
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function renderOnLambda(
  cfg: WorkerConfig,
  props: MakeoverProps,
  onProgress: (fraction: number) => void,
): Promise<Buffer> {
  if (!cfg.lambda) throw new Error('Lambda is not configured.');
  const { renderMediaOnLambda, getRenderProgress } = await import('@remotion/lambda/client');
  const { region, functionName, serveUrl: site } = cfg.lambda;
  const awsRegion = region as Parameters<typeof renderMediaOnLambda>[0]['region'];

  const { renderId, bucketName } = await renderMediaOnLambda({
    region: awsRegion,
    functionName,
    serveUrl: site,
    composition: COMPOSITION_ID,
    inputProps: props as unknown as Record<string, unknown>,
    codec: 'h264',
    imageFormat: 'jpeg',
    maxRetries: 1,
    privacy: 'public',
    framesPerLambda: 150,
    downloadBehavior: { type: 'play-in-browser' },
  });

  const deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    const p = await getRenderProgress({ renderId, bucketName, functionName, region: awsRegion });
    if (p.fatalErrorEncountered) {
      throw new Error(`Lambda render failed: ${p.errors[0]?.message ?? 'unknown error'}`);
    }
    onProgress(p.overallProgress);
    if (p.done && p.outputFile) {
      const res = await fetch(p.outputFile, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Could not download the Lambda render (HTTP ${res.status}).`);
      return Buffer.from(await res.arrayBuffer());
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('Lambda render did not finish within 20 minutes.');
}

export function render(cfg: WorkerConfig, props: MakeoverProps, onProgress: (fraction: number) => void): Promise<Buffer> {
  return cfg.mode === 'lambda' ? renderOnLambda(cfg, props, onProgress) : renderLocal(cfg, props, onProgress);
}
