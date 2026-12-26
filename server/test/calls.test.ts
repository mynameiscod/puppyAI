import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

// Claude is never really called in tests: the SDK client is replaced, its error classes are kept.
const mockStream = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  const real = jest.requireActual('@anthropic-ai/sdk');
  class Fake extends real.default {
    constructor(o: unknown) {
      super(o);
      (this as any).beta = { messages: { stream: (p: unknown) => ({ finalMessage: () => mockStream(p) }) } };
    }
  }
  return { __esModule: true, ...real, default: Fake };
});
jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined), queueIdeas: jest.fn(async () => undefined), queueCrm: jest.fn(async () => undefined), queueCalls: jest.fn(async () => undefined) }));

import { createApp } from '../src/app';
import { savedKeys } from '../src/env';
import { queueCalls } from '../src/jobs/queue';
import { signIn } from '../src/middleware/auth';
import { Call, CallBatch, Crm, Tenant, User } from '../src/models';
import { buildCalls, collectCalls, readCalls, reviewTranscripts, runCalls, scrub, sendCalls, toSeconds, transcriptText } from '../src/services/calls';
import { crmHttp, sealToken } from '../src/services/crm';
import { audioExt, readTranscript, speech } from '../src/services/speech';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => { savedKeys.set('ANTHROPIC_API_KEY', 'sk-ant-test-key-0123456789abcdef'); savedKeys.set('SARVAM_API_KEY', 'sk_test_sarvam_0123456789'); });
afterEach(async () => { jest.restoreAllMocks(); mockStream.mockReset(); (queueCalls as jest.Mock).mockClear(); savedKeys.clear(); await clearDb(); });

const NOW = new Date('2026-12-24T06:00:00Z');
const MAPPING = { id: 'callId', at: 'startedAt', transcript: '', recording: 'recordingUrl', leadId: 'leadId', counselor: 'counsellor', seconds: 'duration' };

async function workspace(calls: Record<string, unknown> = {}) {
  const tenant = await Tenant.create({ name: 'Rival Academy' });
  const tenantId = tenant._id;
  await Crm.create({
    tenantId, provider: 'custom_api', url: 'https://crm.example.com/api/leads', authHeader: 'x-api-key', sealedToken: sealToken(tenantId, 'crm-secret'),
    calls: { url: 'https://crm.example.com/api/calls?from={from}', recordsPath: 'data', mapping: MAPPING, monthlyMinutes: 1000, minSeconds: 60, ...calls },
  });
  return tenantId;
}

const callList = () => ({ data: [
  { callId: 'C1', startedAt: '2026-12-23 10:00:00', recordingUrl: 'https://crm.example.com/rec/1.mp3', leadId: 'L1', counsellor: 'Kavitha', duration: '320', studentPhone: '9876543210' },
  { callId: 'C2', startedAt: '2026-12-23 11:00:00', recordingUrl: 'https://storage.example.net/rec/2.m4a?sig=abc', leadId: 'L2', counsellor: 'Swarna', duration: '04:10' },
  { callId: 'C3', startedAt: '2026-12-23 12:00:00', recordingUrl: 'https://crm.example.com/rec/3.mp3', leadId: 'L3', counsellor: 'Kavitha', duration: '25' },
  { callId: 'C4', startedAt: '2026-10-01 12:00:00', recordingUrl: 'https://crm.example.com/rec/4.mp3', leadId: 'L4', counsellor: 'Kavitha', duration: '200' },
  { callId: 'C5', startedAt: '2026-12-23 13:00:00', recordingUrl: '', leadId: 'L5', counsellor: 'Kavitha', duration: '200' },
] });

const review = (over: Record<string, unknown> = {}) => ({
  stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 5000, output_tokens: 1000 },
  content: [{ type: 'text', text: JSON.stringify({
    talkedTo: 'student', language: 'mixed', outcome: 'thinking', score: 6,
    objections: [{ kind: 'fee', note: 'Fee is too high for now, call 98765 43210', handled: false }, { kind: 'placement', note: 'Wants a job guarantee', handled: true }, { kind: 'fee', note: 'again', handled: true }],
    checks: { background: 'yes', course: 'yes', placement: 'yes', fee: 'no', objection: 'no', demo: 'no', nextStep: 'yes', language: 'yes' },
    summary: 'The student asked about the fee and placements and will decide later.', tip: 'Offer a demo date before the call ends.', ...over,
  }) }],
});
const WORDS = 'Speaker 0: Namaste, CodeBegun nundi matladutunnanu. Java Full Stack course gurinchi enquiry chesaru.\nSpeaker 1: Avunu, fee entha? Placement guarantee unda?';

test('call lengths, transcripts, file endings and personal details', () => {
  expect([toSeconds('95'), toSeconds('95.6'), toSeconds('1:35'), toSeconds('00:01:35'), toSeconds(''), toSeconds('soon')]).toEqual([95, 96, 95, 95, null, null]);
  expect(readTranscript({ diarized_transcript: { entries: [
    { transcript: 'Hello', start_time_seconds: 0, end_time_seconds: 2.4, speaker_id: '0' },
    { transcript: 'Fee entha?', start_time_seconds: 2.5, end_time_seconds: 61.6, speaker_id: '1' },
    { transcript: '  ', start_time_seconds: 62, end_time_seconds: 63, speaker_id: '0' },
  ] } })).toEqual({ text: 'Speaker 0: Hello\nSpeaker 1: Fee entha?', seconds: 63 });
  expect(readTranscript({ transcript: 'Only text' })).toEqual({ text: 'Only text', seconds: null });
  expect([audioExt('audio/mpeg', 'https://x/a'), audioExt('', 'https://x/a.M4A?sig=1'), audioExt('application/octet-stream', 'https://x/a')]).toEqual(['mp3', 'm4a', 'mp3']);
  expect(scrub('Call 98765 43210 or +91-98765-43210, mail a.b@x.com, batch of 2026')).toBe('Call [number] or [number], mail [email], batch of 2026');
});

test('calls are read from the CRM, sent to Sarvam within the month\'s minutes, reviewed by Claude, and only the review is kept', async () => {
  const tenantId = await workspace();
  const get = jest.spyOn(crmHttp, 'get').mockResolvedValue(callList());
  const audio = jest.spyOn(crmHttp, 'audio').mockResolvedValue({ body: Buffer.alloc(5000, 1), type: 'audio/mpeg' });
  jest.spyOn(speech, 'createJob').mockResolvedValue('job-1');
  const upload = jest.spyOn(speech, 'upload').mockResolvedValue();
  const start = jest.spyOn(speech, 'start').mockResolvedValue();

  await readCalls(tenantId, NOW);
  expect(get).toHaveBeenCalledWith('https://crm.example.com/api/calls?from=2026-12-10', { 'x-api-key': 'crm-secret' });
  const byId = Object.fromEntries((await Call.find({ tenantId })).map((c) => [c.externalId, c]));
  expect(Object.keys(byId).sort()).toEqual(['C1', 'C2', 'C3', 'C4']);
  expect([byId.C1!.state, byId.C2!.state, byId.C3!.state, byId.C4!.state]).toEqual(['waiting', 'waiting', 'skipped', 'skipped']);
  expect([byId.C1!.seconds, byId.C2!.seconds, byId.C1!.counselor]).toEqual([320, 250, 'Kavitha']);
  expect(byId.C3!.note).toMatch(/Shorter than 60/);
  // Nothing but the mapped fields: the student's phone number is never kept.
  expect(JSON.stringify(await Call.collection.find({}).toArray())).not.toContain('9876543210');

  expect(await sendCalls(tenantId, NOW)).toBe(true);
  // The CRM key goes only to the CRM's own address.
  expect(audio).toHaveBeenCalledWith('https://storage.example.net/rec/2.m4a?sig=abc', {});
  expect(audio).toHaveBeenCalledWith('https://crm.example.com/rec/1.mp3', { 'x-api-key': 'crm-secret' });
  expect(upload.mock.calls[0]![2].map((f) => f.name)).toEqual(['call-1.mp3', 'call-2.mp3']);
  expect(start).toHaveBeenCalledWith('sk_test_sarvam_0123456789', 'job-1');
  const sent = await Call.find({ tenantId, state: 'sent' }).select('+recordingUrl');
  expect(sent.map((c) => [c.externalId, c.fileName, c.recordingUrl])).toEqual(expect.arrayContaining([['C2', 'call-1.mp3', ''], ['C1', 'call-2.mp3', '']]));
  // One job at a time.
  expect(await sendCalls(tenantId, NOW)).toBe(false);

  const status = jest.spyOn(speech, 'status').mockResolvedValueOnce({ state: 'Running', files: [] });
  expect(await collectCalls(tenantId, NOW)).toBe(true);
  status.mockResolvedValueOnce({ state: 'Completed', files: [
    { input: 'call-1.mp3', output: '0.json', ok: true, error: '' }, { input: 'call-2.mp3', output: '1.json', ok: false, error: 'Audio could not be decoded' },
  ] });
  jest.spyOn(speech, 'results').mockResolvedValue({ '0.json': { diarized_transcript: { entries: [{ transcript: WORDS, start_time_seconds: 0, end_time_seconds: 240, speaker_id: '0' }] } } });
  mockStream.mockResolvedValueOnce(review());
  expect(await collectCalls(tenantId, NOW)).toBe(false);

  const params = mockStream.mock.calls[0][0];
  expect(params).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', thinking: { type: 'adaptive' }, output_config: { effort: 'medium', format: { type: 'json_schema' } } });
  expect(params.messages[0].content).toContain('<transcript>\nSpeaker 0: Speaker 0: Namaste');
  const c2 = await Call.findOne({ tenantId, externalId: 'C2' });
  expect(c2).toMatchObject({ state: 'done', outcome: 'thinking', score: 6, speechSeconds: 240, model: 'claude-opus-5-5' });
  expect(c2!.objections.map((o) => [o.kind, o.note, o.handled])).toEqual([['fee', 'Fee is too high for now, call [number]', false], ['placement', 'Wants a job guarantee', true]]);
  // 4 minutes at ₹0.65, and 5,000 + 1,000 tokens at $4 and $20 a million, at ₹88.
  expect(c2!.cost).toBeCloseTo(2.6 + 0.04 * 88, 1);
  expect(await Call.findOne({ tenantId, externalId: 'C1' })).toMatchObject({ state: 'failed', note: 'Sarvam could not read the recording: Audio could not be decoded' });
  expect((await CallBatch.findOne({ tenantId }))!.state).toBe('done');

  const dto = await buildCalls(tenantId, NOW);
  expect(dto).toMatchObject({ calls: 1, minutes: 4, waiting: 0, failed: 1, setup: { connected: true, speechReady: true, aiReady: true } });
  expect(dto.objections).toEqual([{ id: 'fee', calls: 1, handled: 0 }, { id: 'placement', calls: 1, handled: 1 }]);
  expect(dto.checks.find((c) => c.id === 'demo')).toEqual({ id: 'demo', yes: 0, needed: 1 });
  expect(dto.counselors).toEqual([{ name: 'Swarna', calls: 1, score: 6, good: 0, weakest: null, tip: 'Offer a demo date before the call ends.' }]);
  expect(dto.recent[0]).toMatchObject({ counselor: 'Swarna', outcome: 'thinking', seconds: 240 });
});

test('the month\'s minutes cap what is sent, a call with no conversation needs no Claude, and Sarvam trouble leaves calls waiting', async () => {
  const tenantId = await workspace({ monthlyMinutes: 5 });
  jest.spyOn(crmHttp, 'get').mockResolvedValue(callList());
  jest.spyOn(crmHttp, 'audio').mockResolvedValue({ body: Buffer.alloc(5000, 1), type: 'audio/mpeg' });
  const create = jest.spyOn(speech, 'createJob').mockRejectedValueOnce(new (jest.requireActual('../src/services/speech').SpeechError)('The Sarvam account has no credit left. Add credit in the Sarvam dashboard.'));
  await readCalls(tenantId, NOW);
  expect(await sendCalls(tenantId, NOW)).toBe(false);
  expect((await Crm.findOne({ tenantId }))!.calls!.lastError).toMatch(/no credit/);
  expect(await Call.countDocuments({ tenantId, state: 'waiting' })).toBe(2);

  create.mockResolvedValue('job-2');
  const upload = jest.spyOn(speech, 'upload').mockResolvedValue();
  jest.spyOn(speech, 'start').mockResolvedValue();
  expect(await sendCalls(tenantId, NOW)).toBe(true);
  // Only the 4 minute 10 second call fits in 5 minutes.
  expect(upload.mock.calls[0]![2]).toHaveLength(1);
  expect((await Call.findOne({ tenantId, state: 'sent' }))!.externalId).toBe('C2');

  jest.spyOn(speech, 'status').mockResolvedValue({ state: 'Completed', files: [{ input: 'call-1.mp3', output: '0.json', ok: true, error: '' }] });
  jest.spyOn(speech, 'results').mockResolvedValue({ '0.json': { diarized_transcript: { entries: [{ transcript: 'Hello?', start_time_seconds: 0, end_time_seconds: 70, speaker_id: '0' }] } } });
  expect(await runCalls(tenantId, NOW, false)).toBe(false);
  expect(mockStream).not.toHaveBeenCalled();
  expect(await Call.findOne({ tenantId, externalId: 'C2' })).toMatchObject({ state: 'done', outcome: 'noTalk', talkedTo: 'nobody', speechSeconds: 70 });
  // The month is used up by now, so the last call waits for next month.
  expect(await Call.findOne({ tenantId, externalId: 'C1' })).toMatchObject({ state: 'waiting' });
});

test('Puppy talks to Sarvam the way its API asks', async () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchMock = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(json({ job_id: 'job-9', job_state: 'Accepted' }))
    .mockResolvedValueOnce(json({ job_id: 'job-9', upload_urls: { 'call-1.mp3': { file_url: 'https://sarvam.blob.core.windows.net/in/call-1.mp3?sig=x' } } }))
    .mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(json({ job_state: 'Completed', job_details: [{ inputs: [{ file_name: 'call-1.mp3' }], outputs: [{ file_name: '0.json' }], state: 'Success' }] }))
    .mockResolvedValueOnce(json({ download_urls: { '0.json': { file_url: 'https://sarvam.blob.core.windows.net/out/0.json?sig=y' } } }))
    .mockResolvedValueOnce(json({ transcript: 'Hello' }))
    .mockResolvedValueOnce(json({ error: { message: 'bad key' } }, 403));
  const key = 'sk_test_sarvam_0123456789';
  expect(await speech.createJob(key)).toBe('job-9');
  await speech.upload(key, 'job-9', [{ name: 'call-1.mp3', body: Buffer.from('abc'), type: 'audio/mpeg' }]);
  expect(await speech.status(key, 'job-9')).toEqual({ state: 'Completed', files: [{ input: 'call-1.mp3', output: '0.json', ok: true, error: '' }] });
  expect(await speech.results(key, 'job-9', ['0.json'])).toEqual({ '0.json': { transcript: 'Hello' } });
  await expect(speech.start(key, 'job-9')).rejects.toThrow('Sarvam did not accept the key');

  const [create, links, put, status, download, , start] = fetchMock.mock.calls;
  expect(create![0]).toBe('https://api.sarvam.ai/speech-to-text/job/v1');
  expect((create![1]!.headers as Record<string, string>)['api-subscription-key']).toBe(key);
  expect(JSON.parse(create![1]!.body as string)).toEqual({ job_parameters: { model: 'saaras:v4', mode: 'codemix', language_code: 'unknown', with_diarization: true, num_speakers: 2 } });
  expect([links![0], JSON.parse(links![1]!.body as string)]).toEqual(['https://api.sarvam.ai/speech-to-text/job/v1/upload-files', { job_id: 'job-9', files: ['call-1.mp3'] }]);
  expect([put![1]!.method, put![1]!.headers]).toEqual(['PUT', { 'Content-Type': 'audio/mpeg', 'x-ms-blob-type': 'BlockBlob' }]);
  expect([status![0], status![1]!.method]).toEqual(['https://api.sarvam.ai/speech-to-text/job/v1/job-9/status', 'GET']);
  expect(JSON.parse(download![1]!.body as string)).toEqual({ job_id: 'job-9', files: ['0.json'] });
  expect([start![0], start![1]!.method]).toEqual(['https://api.sarvam.ai/speech-to-text/job/v1/job-9/start', 'POST']);
});

test('transcripts as CRMs write them', () => {
  expect(transcriptText('  Hello there  ')).toBe('Hello there');
  expect(transcriptText([{ speaker: 'Agent', text: 'Namaste' }, { speaker: 'Customer', text: 'Fee entha?' }, { speaker: 'Agent', text: '' }])).toBe('Agent: Namaste\nCustomer: Fee entha?');
  expect(transcriptText({ segments: [{ speaker_id: 0, transcript: 'Hi' }, { speaker_id: 1, transcript: 'Hello' }] })).toBe('0: Hi\n1: Hello');
  expect(transcriptText(['Line one', 'Line two'])).toBe('Line one\nLine two');
  expect(transcriptText({ utterances: [{ role: 'counsellor', content: 'Demo on Monday?' }] })).toBe('counsellor: Demo on Monday?');
  expect([transcriptText(null), transcriptText(42), transcriptText({ other: 1 })]).toEqual(['', '', '']);
});

test('a CRM that writes transcripts needs no Sarvam: Claude reviews them straight away, and "always the recording" is the owner\'s choice', async () => {
  const tenantId = await workspace({ mapping: { ...MAPPING, transcript: 'analysis.transcript' } });
  savedKeys.delete('SARVAM_API_KEY');
  const words = [{ speaker: 'Agent', text: 'Namaste, Java Full Stack course gurinchi call chestunnanu.' }, { speaker: 'Customer', text: 'Fee entha? Placement guarantee unda?' }];
  const list = { data: [
    { callId: 'T1', startedAt: '2026-12-23 10:00:00', counsellor: 'Swarna', duration: '300', analysis: { transcript: words } },
    { callId: 'T2', startedAt: '2026-12-23 11:00:00', counsellor: 'Kavitha', duration: '200', recordingUrl: 'https://crm.example.com/rec/2.mp3', analysis: { transcript: words } },
    { callId: 'T3', startedAt: '2026-12-23 12:00:00', counsellor: 'Kavitha', duration: '200', recordingUrl: 'https://crm.example.com/rec/3.mp3' },
  ] };
  jest.spyOn(crmHttp, 'get').mockResolvedValue(list);
  const createJob = jest.spyOn(speech, 'createJob');
  mockStream.mockResolvedValue(review());

  expect(await runCalls(tenantId, NOW)).toBe(false);
  expect(createJob).not.toHaveBeenCalled();
  expect(mockStream).toHaveBeenCalledTimes(2);
  expect(mockStream.mock.calls[0][0].messages[0].content).toContain('Agent: Namaste, Java Full Stack');
  const t1 = await Call.findOne({ tenantId, externalId: 'T1' }).select('+transcript +recordingUrl');
  // The CRM's transcript is used once and not kept.
  expect(t1).toMatchObject({ state: 'done', via: 'crm', speechSeconds: 300, transcript: '', recordingUrl: '' });
  // No Sarvam cost: only Claude's 5,000 + 1,000 tokens.
  expect(t1!.cost).toBeCloseTo(0.04 * 88, 1);
  // Only a recording and no Sarvam key: it waits.
  expect(await Call.findOne({ tenantId, externalId: 'T3' })).toMatchObject({ state: 'waiting' });

  // With "always the recording" and Sarvam set up, a call with both goes to Sarvam.
  await Call.deleteMany({ tenantId });
  await Crm.updateOne({ tenantId }, { 'calls.source': 'recording' });
  savedKeys.set('SARVAM_API_KEY', 'sk_test_sarvam_0123456789');
  mockStream.mockClear();
  jest.spyOn(crmHttp, 'audio').mockResolvedValue({ body: Buffer.alloc(5000, 1), type: 'audio/mpeg' });
  createJob.mockResolvedValue('job-3');
  const upload = jest.spyOn(speech, 'upload').mockResolvedValue();
  jest.spyOn(speech, 'start').mockResolvedValue();
  await readCalls(tenantId, NOW);
  expect(await reviewTranscripts(tenantId, NOW)).toBe(false);
  // T1 has no recording, so its transcript is used.
  expect(mockStream).toHaveBeenCalledTimes(1);
  expect(await sendCalls(tenantId, NOW)).toBe(true);
  expect(upload.mock.calls[0]![2]).toHaveLength(2);
  expect((await Call.find({ tenantId, state: 'sent' }).select('+transcript')).map((c) => [c.externalId, c.transcript]).sort()).toEqual([['T2', ''], ['T3', '']]);
});

test('owners set up the calls address; everyone sees the Calls page', async () => {
  const tenantId = await workspace({ url: '' });
  const user = async (role: 'owner' | 'viewer') => {
    const u = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
    let token = '';
    signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, u);
    return (r: request.Test) => r.set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`);
  };
  const owner = await user('owner'), viewer = await user('viewer');

  const page = await viewer(request(app).get('/api/calls'));
  expect(page.status).toBe(200);
  expect(page.body).toMatchObject({ calls: 0, setup: { connected: false } });
  expect((await viewer(request(app).put('/api/calls/setup').send({ url: '', mapping: {}, monthlyMinutes: 10, minSeconds: 60 }))).status).toBe(403);

  const body = { url: 'https://crm.example.com/api/calls', recordsPath: 'data', mapping: { ...MAPPING, recording: '' }, monthlyMinutes: 600, minSeconds: 45 };
  expect((await owner(request(app).put('/api/calls/setup').send(body))).body.error).toMatch(/Transcript, the Recording link, or both/);
  expect((await owner(request(app).put('/api/calls/setup').send({ ...body, url: 'http://crm.example.com/x', mapping: MAPPING }))).body.error).toMatch(/https/);
  const saved = await owner(request(app).put('/api/calls/setup').send({ ...body, mapping: MAPPING }));
  expect(saved.status).toBe(200);
  expect(saved.body).toMatchObject({ url: 'https://crm.example.com/api/calls', monthlyMinutes: 600, minSeconds: 45, mapping: MAPPING, speechReady: true });
  expect(queueCalls).toHaveBeenCalledWith(tenantId);

  jest.spyOn(crmHttp, 'get').mockResolvedValue(callList());
  const test_ = await owner(request(app).post('/api/calls/test').send({ url: 'https://crm.example.com/api/calls', recordsPath: 'data' }));
  expect(test_.body.count).toBe(5);
  expect(test_.body.fields.map((f: { name: string }) => f.name)).toContain('recordingUrl');
  jest.spyOn(crmHttp, 'get').mockResolvedValue({ data: [{ callId: 'X', analysis: { transcript: [{ speaker: 'A', text: 'hi' }], score: 25 } }] });
  const nested = await owner(request(app).post('/api/calls/test').send({ url: 'https://crm.example.com/api/calls', recordsPath: 'data' }));
  expect(nested.body.fields).toEqual(expect.arrayContaining([{ name: 'analysis.transcript', example: 'a list of 1 parts' }, { name: 'analysis.score', example: '25' }]));
  const onlyWords = await owner(request(app).put('/api/calls/setup').send({ ...body, mapping: { ...MAPPING, recording: '', transcript: 'analysis.transcript' }, source: 'auto' }));
  expect(onlyWords.status).toBe(200);
  expect(onlyWords.body).toMatchObject({ source: 'auto', mapping: { transcript: 'analysis.transcript', recording: '' } });
});
