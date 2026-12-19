/**
 * Worker configuration. Read from the environment (and, for convenience, from
 * ../.env and ./.env when present — values already in the environment win), and
 * checked up front so a missing variable is one clear message at start-up, not
 * a stack trace halfway through somebody's render.
 */

import fs from 'node:fs';
import path from 'node:path';

export type RenderMode = 'local' | 'lambda';

export interface WorkerConfig {
  supabaseUrl: string;
  serviceKey: string;
  r2: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
    publicBaseUrl: string;
  };
  mode: RenderMode;
  lambda: { region: string; functionName: string; serveUrl: string } | null;
  /** Chromium for both Playwright and Remotion; unset lets each use its own. */
  browserExecutable: string | undefined;
  noSandbox: boolean;
  pollMs: number;
  /** A job in capturing/rendering with no heartbeat for this long is presumed dead and re-queued. */
  staleMs: number;
  webhookSecret: string | undefined;
  workerName: string;
}

export class ConfigError extends Error {
  constructor(public readonly missing: string[], message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function loadDotenv(file: string): void {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1];
    if (!key || process.env[key] !== undefined) continue;
    let value = m[2] ?? '';
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    process.env[key] = value;
  }
}

/** Read ../.env then ./.env into process.env, without overriding anything already set. */
export function loadDotenvFiles(): void {
  loadDotenv(path.resolve(process.cwd(), '../.env'));
  loadDotenv(path.resolve(process.cwd(), '.env'));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, readDotenv = true): WorkerConfig {
  if (readDotenv) loadDotenvFiles();

  const required = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET_NAME',
    'R2_PUBLIC_BASE_URL',
  ];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) {
    throw new ConfigError(
      missing,
      `Missing environment variables: ${missing.join(', ')}. Set them in the environment or in ../.env (see docs/tiktok-siteflip-setup.md).`,
    );
  }

  const lambdaVars = ['REMOTION_LAMBDA_FUNCTION_NAME', 'REMOTION_LAMBDA_SERVE_URL', 'REMOTION_AWS_REGION'];
  const lambdaSet = lambdaVars.filter((k) => env[k]);
  if (lambdaSet.length > 0 && lambdaSet.length < lambdaVars.length) {
    const lambdaMissing = lambdaVars.filter((k) => !env[k]);
    throw new ConfigError(lambdaMissing, `Lambda rendering is half configured. Also set: ${lambdaMissing.join(', ')} (or unset the others to render locally).`);
  }
  const lambda =
    lambdaSet.length === lambdaVars.length
      ? { region: env.REMOTION_AWS_REGION as string, functionName: env.REMOTION_LAMBDA_FUNCTION_NAME as string, serveUrl: env.REMOTION_LAMBDA_SERVE_URL as string }
      : null;

  return {
    supabaseUrl: (env.SUPABASE_URL as string).replace(/\/+$/, ''),
    serviceKey: env.SUPABASE_SERVICE_ROLE_KEY as string,
    r2: {
      accountId: env.R2_ACCOUNT_ID as string,
      accessKeyId: env.R2_ACCESS_KEY_ID as string,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY as string,
      bucket: env.R2_BUCKET_NAME as string,
      publicBaseUrl: (env.R2_PUBLIC_BASE_URL as string).replace(/\/+$/, ''),
    },
    mode: lambda ? 'lambda' : 'local',
    lambda,
    browserExecutable: env.BROWSER_EXECUTABLE || undefined,
    noSandbox: env.CHROMIUM_NO_SANDBOX === '1',
    pollMs: Math.max(3000, Number(env.WORKER_POLL_MS) || 15000),
    staleMs: Math.max(60_000, Number(env.WORKER_STALE_MS) || 20 * 60_000),
    webhookSecret: env.RENDER_WEBHOOK_SECRET || undefined,
    workerName: env.WORKER_NAME || `worker-${process.pid}`,
  };
}
