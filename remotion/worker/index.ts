/**
 * TikTok SiteFlip render worker.
 *
 *   npm run worker                 poll for queued episodes forever
 *   npm run worker:once            render everything queued, then exit
 *   npm run worker -- --campaign <uuid>   render one episode (must be queued)
 *   npm run worker:serve           also listen for POST /render pings (set
 *                                  RENDER_WEBHOOK_URL in the app to this URL)
 *   --recapture                    re-record the BEFORE sites too
 *
 * See docs/tiktok-siteflip-setup.md.
 */

import http from 'node:http';
import { ConfigError, loadConfig, type WorkerConfig } from './config';
import { Db } from './db';
import { JobRunner, shortId } from './job';
import { Storage } from './storage';

interface Args {
  once: boolean;
  serve: boolean;
  recapture: boolean;
  campaign: string | null;
  port: number;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 ? (argv[i + 1] ?? null) : null;
  };
  return {
    once: argv.includes('--once'),
    serve: argv.includes('--serve'),
    recapture: argv.includes('--recapture'),
    campaign: get('--campaign'),
    port: Number(get('--port') ?? process.env.PORT ?? 8787) || 8787,
  };
}

const log = (line: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let cfg: WorkerConfig;
  try {
    cfg = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      process.exit(2);
    }
    throw e;
  }

  const db = new Db(cfg);
  const runner = new JobRunner(cfg, db, new Storage(cfg));
  log(`SiteFlip worker "${cfg.workerName}" — render mode: ${cfg.mode}`);

  let busy = false;
  let rerun = false;
  const tick = async (): Promise<number> => {
    if (busy) {
      rerun = true;
      return 0;
    }
    busy = true;
    let processed = 0;
    try {
      do {
        rerun = false;
        const queue = args.campaign
          ? [await db.getCampaign(args.campaign)].filter((c): c is NonNullable<typeof c> => !!c)
          : await db.listRenderable();
        for (const c of queue) {
          log(`Picking up ${shortId(c.id)} — ${c.title}`);
          if (await runner.run(c, { recapture: args.recapture, log })) processed += 1;
          else log(`${shortId(c.id)} was claimed by another worker.`);
        }
      } while (rerun);
    } catch (e) {
      log(`Poll failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      busy = false;
    }
    return processed;
  };

  if (args.once || args.campaign) {
    const n = await tick();
    log(`Done: ${n} episode${n === 1 ? '' : 's'} processed.`);
    await runner.close();
    return;
  }

  if (args.serve) {
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, busy }));
        return;
      }
      if (req.method === 'POST' && req.url?.split('?')[0] === '/render') {
        const expected = cfg.webhookSecret;
        if (expected && req.headers.authorization !== `Bearer ${expected}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
        void tick();
        return;
      }
      res.writeHead(404).end();
    });
    server.listen(args.port, () => log(`Listening for render pings on :${args.port} (POST /render, GET /health)`));
    if (!cfg.webhookSecret) log('WARNING: RENDER_WEBHOOK_SECRET is not set — anyone who can reach this port can trigger a poll.');
  }

  log(`Polling every ${Math.round(cfg.pollMs / 1000)}s. Ctrl-C to stop.`);
  const stop = async (): Promise<void> => {
    log('Stopping…');
    await runner.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  await tick();
  setInterval(() => void tick(), cfg.pollMs);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
