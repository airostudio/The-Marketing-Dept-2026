/**
 * Cloudflare R2 uploads (S3-compatible) for the worker: the site recordings
 * and the finished MP4. Uses the AWS SDK, as the worker is a normal Node
 * process; the serverless API uses its own zero-dependency signer for the
 * voiceover clips, into the same bucket and under the same prefix.
 */

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { WorkerConfig } from './config';

export class Storage {
  private readonly s3: S3Client;

  constructor(private readonly cfg: WorkerConfig) {
    this.s3 = new S3Client({
      region: 'auto',
      endpoint: `https://${cfg.r2.accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: cfg.r2.accessKeyId, secretAccessKey: cfg.r2.secretAccessKey },
    });
  }

  /** Upload and return the public URL. */
  async put(key: string, body: Buffer, contentType: string): Promise<string> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.cfg.r2.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return `${this.cfg.r2.publicBaseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }
}
