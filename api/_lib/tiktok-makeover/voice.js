/**
 * api/_lib/tiktok-makeover/voice.js — ElevenLabs text-to-speech for one beat.
 *
 * Each beat is voiced on its own and placed at its own start second in the
 * video, so a voice that runs a little long or short stays inside its own
 * window instead of pushing every later beat off its picture.
 *
 * Env: ELEVENLABS_API_KEY (required for voiceover), ELEVENLABS_VOICE_ID
 * (optional — defaults to a stock voice), ELEVENLABS_MODEL_ID (optional).
 */

'use strict';

const crypto = require('crypto');

const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';
const DEFAULT_MODEL_ID = 'eleven_multilingual_v2';

function voiceSettings() {
  return {
    voiceId: process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID,
    modelId: process.env.ELEVENLABS_MODEL_ID || DEFAULT_MODEL_ID,
  };
}

/**
 * A stable fingerprint of what a clip says and who says it. A beat whose text
 * and voice have not changed keeps its existing clip, so re-queuing a render
 * does not spend ElevenLabs credits on audio that already exists.
 */
function audioHash(text, voiceId, modelId) {
  return crypto.createHash('sha256').update(`${voiceId}\n${modelId}\n${String(text).trim()}`).digest('hex').slice(0, 16);
}

/**
 * @param {string} text
 * @param {{apiKey:string, voiceId:string, modelId:string}} cfg
 * @param {{fetch?: typeof fetch}} [deps]
 * @returns {Promise<Buffer>} an MP3
 * @throws {Error} with `.status` and a message the studio can show as-is
 */
async function synthesize(text, cfg, deps = {}) {
  const f = deps.fetch || fetch;
  const res = await f(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(cfg.voiceId)}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: { 'xi-api-key': cfg.apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text,
        model_id: cfg.modelId,
        voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true, speed: 1.05 },
      }),
      signal: AbortSignal.timeout(45000),
    }
  );

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detail = body && body.detail && (typeof body.detail === 'string' ? body.detail : (body.detail.message || body.detail.status));
    const err = new Error(
      res.status === 401 ? 'ElevenLabs rejected ELEVENLABS_API_KEY.'
        : res.status === 402 || /quota/i.test(String(detail || '')) ? 'ElevenLabs says the account is out of characters.'
          : res.status === 404 || res.status === 422 ? `ElevenLabs could not use voice "${cfg.voiceId}"${detail ? ` (${detail})` : ''}. Check ELEVENLABS_VOICE_ID.`
            : `ElevenLabs error ${res.status}${detail ? `: ${detail}` : ''}`
    );
    err.status = res.status;
    throw err;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('ElevenLabs returned an empty clip.');
  return buf;
}

module.exports = { synthesize, audioHash, voiceSettings, DEFAULT_VOICE_ID, DEFAULT_MODEL_ID };
