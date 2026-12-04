/**
 * api/_lib/social-media.js — make a post's image something Instagram (and
 * TikTok) can actually publish: a JPEG at a public https address.
 *
 * Nancy's images are PNG, often stored inside the post itself as a data:
 * image, which no network can fetch. hostedJpeg() converts PNG to JPEG
 * (image-jpeg.js), puts it on the business's R2 hosting, and swaps the post's
 * image for that address so it's only done once (and the row stops carrying
 * megabytes of image).
 *
 * What it can't do, it says, with kind 'unsupported' or 'not_configured':
 *   - an SVG (Nancy's designed-template fallback) can't be converted here
 *   - with no R2 hosting there is nowhere to put the image
 */

'use strict';

const { pngToJpeg } = require('./image-jpeg.js');
const { uploadToR2, isR2Configured } = require('./r2.js');

function fail(message, kind) { const e = new Error(message); e.kind = kind; return e; }
const isHostedJpeg = (u) => /^https:\/\/[^\s]+\.jpe?g(\?[^\s]*)?$/i.test(String(u || ''));

/** The image's bytes and type, from a data: image or an https address. */
async function load(src, deps = {}) {
  const m = String(src).match(/^data:([^;,]+)(;base64)?,(.*)$/s);
  if (m) return { mime: m[1].toLowerCase(), buf: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])) };
  if (!/^https:\/\//i.test(src)) throw fail('The post\'s image isn\'t at a secure web address.', 'permanent');
  let res;
  try { res = await (deps.fetch || fetch)(src, { signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw fail(`The post's image couldn't be downloaded (${e.message}).`, 'transient'); }
  if (!res.ok) throw fail(`The post's image couldn't be downloaded (HTTP ${res.status}).`, res.status >= 500 ? 'transient' : 'permanent');
  return { mime: String(res.headers.get('content-type') || '').split(';')[0].toLowerCase(), buf: Buffer.from(await res.arrayBuffer()) };
}

/**
 * @returns {Promise<string>} an https address of a JPEG version of the post's image
 */
async function hostedJpeg(sb, post, deps = {}) {
  const src = post.image_url || post.imageUrl;
  if (!src) throw fail('Instagram only publishes posts with an image, and this post has none.', 'permanent');
  if (isHostedJpeg(src)) return src;
  const { mime, buf } = await load(src, deps);
  let jpeg;
  if (/jpe?g/.test(mime) || (buf[0] === 0xff && buf[1] === 0xd8)) jpeg = buf;
  else if (/png/.test(mime) || buf.subarray(1, 4).toString() === 'PNG') {
    try { jpeg = pngToJpeg(buf); } catch (e) { throw fail(`The post's image couldn't be converted for Instagram: ${e.message}`, 'unsupported'); }
  } else if (/svg/.test(mime)) {
    throw fail('This post uses one of Nancy\'s designed-template images (SVG), which Instagram can\'t take. Regenerate the image in Nancy, or replace it with a photo, then reschedule.', 'unsupported');
  } else throw fail(`Instagram only takes JPEG images, and this one is ${mime || 'an unknown type'}.`, 'unsupported');
  const r2 = deps.r2 || { uploadToR2, isR2Configured };
  if (!r2.isR2Configured()) throw fail('Image hosting (R2) isn\'t set up, so the image has no web address Instagram can fetch. Add the R2 details under Settings and the post goes out on the next try.', 'not_configured');
  const url = await r2.uploadToR2(`social/${post.id || Date.now()}-${Date.now().toString(36)}.jpg`, jpeg, 'image/jpeg');
  if (!url) throw fail('Image hosting (R2) has no public address set (R2_PUBLIC_BASE_URL), so Instagram can\'t fetch the image.', 'not_configured');
  if (post.id && sb) {
    await sb('PATCH', `/social_posts?id=eq.${post.id}`, { image_url: url, image_render_status: 'rendered', metadata: { ...(post.metadata || {}), image_converted_from: mime || 'unknown' } });
  }
  post.image_url = url;
  return url;
}

module.exports = { hostedJpeg, isHostedJpeg };
