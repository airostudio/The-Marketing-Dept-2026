/**
 * One-off: deploy the Remotion Lambda function and the composition's site,
 * then print the three variables the worker needs to render on Lambda.
 *
 *   npm run lambda:deploy
 *
 * Needs AWS credentials in REMOTION_AWS_ACCESS_KEY_ID / REMOTION_AWS_SECRET_ACCESS_KEY
 * (the Remotion-recommended IAM user — see https://www.remotion.dev/docs/lambda/setup)
 * and REMOTION_AWS_REGION. Safe to re-run: the function and site are updated in place.
 */

import path from 'node:path';
import { deployFunction, deploySite, getOrCreateBucket } from '@remotion/lambda';
import { loadDotenvFiles } from './config';

async function main(): Promise<void> {
  loadDotenvFiles();
  const region = process.env.REMOTION_AWS_REGION as Parameters<typeof deployFunction>[0]['region'] | undefined;
  if (!region || !process.env.REMOTION_AWS_ACCESS_KEY_ID || !process.env.REMOTION_AWS_SECRET_ACCESS_KEY) {
    console.error('Set REMOTION_AWS_REGION, REMOTION_AWS_ACCESS_KEY_ID and REMOTION_AWS_SECRET_ACCESS_KEY first.');
    process.exit(2);
  }

  console.log('Deploying the Lambda function…');
  const { functionName } = await deployFunction({
    region,
    timeoutInSeconds: 240,
    memorySizeInMb: 3009,
    diskSizeInMb: 10240,
    createCloudWatchLogGroup: true,
  });

  console.log('Preparing the bucket and deploying the site…');
  const { bucketName } = await getOrCreateBucket({ region });
  const { serveUrl } = await deploySite({
    region,
    bucketName,
    entryPoint: path.resolve(__dirname, '..', 'index.ts'),
    siteName: 'siteflip',
  });

  console.log('\nAdd these to the worker environment:\n');
  console.log(`REMOTION_AWS_REGION=${region}`);
  console.log(`REMOTION_LAMBDA_FUNCTION_NAME=${functionName}`);
  console.log(`REMOTION_LAMBDA_SERVE_URL=${serveUrl}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
