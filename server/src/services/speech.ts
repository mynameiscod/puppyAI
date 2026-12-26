import { env } from '../env';

/** Sarvam AI turns call recordings in Telugu, English or a mix of both into text, and tells the two speakers apart. */
const BASE = 'https://api.sarvam.ai';
/** Rupees per minute of audio: speech to text with two speakers told apart, and the language found by itself. */
export const SPEECH_PER_MINUTE = 0.65;
/** Sarvam takes at most 20 files in one job. */
export const FILES_PER_JOB = 20;

/** Thrown with a sentence the person who runs Puppy can act on. */
export class SpeechError extends Error {}

export const speechKey = () => env.key('SARVAM_API_KEY');

async function send(key: string, path: string, init: { method: string; json?: unknown; form?: FormData }): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: init.method,
      headers: { 'api-subscription-key': key, ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new SpeechError('Puppy could not reach Sarvam. It tries again later.');
  }
  if (res.status === 401 || res.status === 403) throw new SpeechError('Sarvam did not accept the key. Check it on the Setup page.');
  if (res.status === 402) throw new SpeechError('The Sarvam account has no credit left. Add credit in the Sarvam dashboard.');
  if (res.status === 429) throw new SpeechError('Sarvam is busy for this key right now. Puppy tries again later.');
  if (res.status >= 400) {
    console.error(`[speech] ${init.method} ${path} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
    throw new SpeechError(`Sarvam answered with an error (${res.status}). Puppy tries again later.`);
  }
  return res.json().catch(() => ({}));
}

export interface SpeechFile { name: string; body: Buffer; type: string }
export interface JobFile { input: string; output: string | null; ok: boolean; error: string }

/** A one second silent recording: checking a key this way costs a fraction of a paisa. */
function silence(): Buffer {
  const rate = 16000, samples = rate, b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

/** Kept on an object so tests can replace it. */
export const speech = {
  async check(key: string): Promise<void> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(silence())], { type: 'audio/wav' }), 'check.wav');
    form.append('model', 'saaras:v4');
    await send(key, '/speech-to-text', { method: 'POST', form });
  },

  async createJob(key: string): Promise<string> {
    const body = await send(key, '/speech-to-text/job/v1', {
      method: 'POST',
      // "codemix" writes English words in English and Telugu words in Telugu, the way counsellors talk.
      json: { job_parameters: { model: 'saaras:v4', mode: 'codemix', language_code: 'unknown', with_diarization: true, num_speakers: 2 } },
    });
    if (typeof body?.job_id !== 'string') throw new SpeechError('Sarvam did not start a job. Puppy tries again later.');
    return body.job_id;
  },

  async upload(key: string, jobId: string, files: SpeechFile[]): Promise<void> {
    const body = await send(key, '/speech-to-text/job/v1/upload-files', { method: 'POST', json: { job_id: jobId, files: files.map((f) => f.name) } });
    for (const f of files) {
      const to = body?.upload_urls?.[f.name]?.file_url;
      if (typeof to !== 'string' || !to.startsWith('https://')) throw new SpeechError('Sarvam did not give a place to upload a recording. Puppy tries again later.');
      // Sarvam's links point to Azure storage, which needs to be told the kind of file.
      const azure = new URL(to).hostname.endsWith('.blob.core.windows.net');
      const res = await fetch(to, {
        method: 'PUT', body: new Uint8Array(f.body),
        headers: { 'Content-Type': f.type || 'application/octet-stream', ...(azure ? { 'x-ms-blob-type': 'BlockBlob' } : {}) },
        signal: AbortSignal.timeout(5 * 60_000),
      }).catch(() => null);
      if (!res || res.status < 200 || res.status > 226) throw new SpeechError('A recording could not be uploaded to Sarvam. Puppy tries again later.');
    }
  },

  async start(key: string, jobId: string): Promise<void> {
    await send(key, `/speech-to-text/job/v1/${encodeURIComponent(jobId)}/start`, { method: 'POST' });
  },

  async status(key: string, jobId: string): Promise<{ state: string; files: JobFile[] }> {
    const body = await send(key, `/speech-to-text/job/v1/${encodeURIComponent(jobId)}/status`, { method: 'GET' });
    const files = (Array.isArray(body?.job_details) ? body.job_details : []).map((d: any): JobFile => ({
      input: String(d?.inputs?.[0]?.file_name ?? ''), output: d?.outputs?.[0]?.file_name ? String(d.outputs[0].file_name) : null,
      ok: d?.state === 'Success', error: String(d?.error_message ?? '').slice(0, 200),
    }));
    return { state: String(body?.job_state ?? ''), files };
  },

  /** The text of each finished file, by output file name. */
  async results(key: string, jobId: string, outputs: string[]): Promise<Record<string, unknown>> {
    if (!outputs.length) return {};
    const body = await send(key, '/speech-to-text/job/v1/download-files', { method: 'POST', json: { job_id: jobId, files: outputs } });
    const out: Record<string, unknown> = {};
    for (const name of outputs) {
      const at = body?.download_urls?.[name]?.file_url;
      if (typeof at !== 'string' || !at.startsWith('https://')) continue;
      const res = await fetch(at, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
      if (res?.ok) out[name] = await res.json().catch(() => null);
    }
    return out;
  },
};

/** One call's words, as "Speaker 0: ..." lines, and how long the audio was. */
export function readTranscript(result: unknown): { text: string; seconds: number | null } {
  const r = result as any;
  const entries = Array.isArray(r?.diarized_transcript?.entries) ? r.diarized_transcript.entries : [];
  let seconds: number | null = null;
  for (const e of entries) if (Number.isFinite(e?.end_time_seconds)) seconds = Math.max(seconds ?? 0, e.end_time_seconds);
  const text = entries.length
    ? entries.map((e: any) => `Speaker ${String(e?.speaker_id ?? '?').replace(/\D/g, '') || '?'}: ${String(e?.transcript ?? '').trim()}`).filter((l: string) => !/:\s*$/.test(l)).join('\n')
    : String(r?.transcript ?? '').trim();
  return { text, seconds: seconds === null ? null : Math.round(seconds) };
}

const EXT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/amr': 'amr', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/webm': 'webm', 'audio/flac': 'flac', 'video/mp4': 'mp4' };
/** A file ending Sarvam knows, from the type the CRM sent or the link itself. */
export function audioExt(type: string, link: string): string {
  const t = EXT[type.split(';')[0]!.trim().toLowerCase()];
  if (t) return t;
  const m = /\.(mp3|m4a|aac|wav|amr|ogg|opus|webm|flac|mp4|wma|3gp)(?:$|\?)/i.exec(link);
  return m ? m[1]!.toLowerCase() : 'mp3';
}
