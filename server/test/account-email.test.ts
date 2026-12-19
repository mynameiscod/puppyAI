import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: () => true }));
import { createApp } from '../src/app';
import { EmailToken, User } from '../src/models';
import { sendReset } from '../src/services/account-email';
import { sendMail } from '../src/services/mail';

const app = createApp();
const sent = sendMail as jest.Mock;
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); sent.mockReset().mockResolvedValue(undefined); await clearDb(); });

const owner = { company: 'CB', name: 'Asha', email: 'a@example.com', password: 'long-enough-1' };
const post = (path: string, body: object = {}) => request(app).post(`/api/auth/${path}`).set('X-Puppy', '1').send(body);

/** Email goes out after the answer, so wait for it rather than guessing a delay. */
async function mails(count: number) {
  for (let i = 0; i < 500 && sent.mock.calls.length < count; i++) await new Promise((r) => setTimeout(r, 10));
  expect(sent).toHaveBeenCalledTimes(count);
  return sent.mock.calls.map(([m]) => ({ ...m, token: m.link.split('#')[1] as string }));
}
async function signup() {
  const agent = request.agent(app).set('X-Puppy', '1') as any;
  await agent.post('/api/auth/signup').send(owner).expect(201);
  const [mail] = await mails(1);
  return { agent, mail: mail! };
}
const me = async (agent: any) => (await agent.get('/api/auth/state')).body.user;

test('sign-up sends a link that confirms the email, and opening it twice is fine', async () => {
  const { agent, mail } = await signup();
  expect(mail.to).toBe(owner.email);
  expect(mail.link).toMatch(/^http:\/\/localhost:5180\/confirm#/);
  expect((await me(agent)).emailConfirmed).toBe(false);
  await post('confirm', { token: mail.token }).expect(200);
  await post('confirm', { token: mail.token }).expect(200);
  expect((await me(agent)).emailConfirmed).toBe(true);
  await agent.post('/api/auth/confirm/resend').expect(200);
  expect(sent).toHaveBeenCalledTimes(1);
});

test('reset changes the password once and signs out every other device', async () => {
  const { agent: oldDevice } = await signup();
  await post('forgot', { email: 'A@Example.com' }).expect(200);
  const token = (await mails(2))[1]!.token;
  const fresh = request.agent(app).set('X-Puppy', '1') as any;
  await fresh.post('/api/auth/reset').send({ token, password: 'brand-new-pass' }).expect(200);
  expect((await me(fresh)).emailConfirmed).toBe(true);
  expect(await me(oldDevice)).toBeNull();
  await post('login', { email: owner.email, password: owner.password }).expect(401);
  await post('login', { email: owner.email, password: 'brand-new-pass' }).expect(200);
  await post('reset', { token, password: 'another-pass-1' }).expect(410);
});

test('the same link used twice at once works only once', async () => {
  await signup();
  await post('forgot', { email: owner.email });
  const token = (await mails(2))[1]!.token;
  const codes = (await Promise.all(['first-pass-12', 'second-pass-1'].map((password) => post('reset', { token, password })))).map((r) => r.status).sort();
  expect(codes).toEqual([200, 410]);
});

test('a weak password does not use up the link, but an hour does', async () => {
  await signup();
  await post('forgot', { email: owner.email });
  const token = (await mails(2))[1]!.token;
  await post('reset', { token, password: 'short' }).expect(400);
  await EmailToken.updateMany({ purpose: 'reset' }, { expiresAt: new Date(Date.now() - 1000) });
  await post('reset', { token, password: 'brand-new-pass' }).expect(410);
});

test('a confirmation link cannot change a password', async () => {
  const { mail } = await signup();
  await post('reset', { token: mail.token, password: 'brand-new-pass' }).expect(410);
});

test('unknown emails get the same answer and no email', async () => {
  const { agent } = await signup();
  const unknown = await post('forgot', { email: 'nobody@example.com' });
  const known = await post('forgot', { email: owner.email });
  expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
  expect((await mails(2)).map((m) => m.to)).toEqual([owner.email, owner.email]);
  expect(await me(agent)).not.toBeNull();
});

test('stores no usable link, and stops after three open requests', async () => {
  const { mail } = await signup();
  expect(JSON.stringify(await EmailToken.find())).not.toContain(mail.token);
  for (let i = 1; i <= 3; i++) { await post('forgot', { email: owner.email }); await mails(1 + i); }
  // Called directly so the test can wait for it to finish without sending.
  await sendReset(owner.email);
  expect(await EmailToken.countDocuments({ purpose: 'reset' })).toBe(3);
  expect(sent).toHaveBeenCalledTimes(4);
});

test('a broken mail server does not break sign-up', async () => {
  sent.mockRejectedValue(new Error('mail server down'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await post('signup', owner).expect(201);
  await mails(1);
  expect(await User.countDocuments()).toBe(1);
  for (let i = 0; i < 500 && !log.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
  expect(log.mock.calls[0]![0]).toBe('[email] confirmation failed: mail server down');
});
