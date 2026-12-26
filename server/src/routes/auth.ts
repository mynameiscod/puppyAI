import bcrypt from 'bcrypt';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { body, validationResult } from 'express-validator';
import type { SessionUser } from '@puppy/shared';
import { env } from '../env';
import { canCreateAds, requireUser, signIn, signOut } from '../middleware/auth';
import { Tenant, User, type UserDoc } from '../models';
import { confirmEmail, resetPassword, sendConfirmation, sendReset } from '../services/account-email';
import { mailReady } from '../services/mail';

export const auth = Router();
const limit = (max: number, minutes: number) => rateLimit({
  windowMs: minutes * 60_000, limit: max, standardHeaders: true, legacyHeaders: false, skip: () => process.env.NODE_ENV === 'test',
  message: { error: `Too many attempts. Try again in ${minutes} minutes.` },
});
// Compared against when the email is unknown, so both cases take the same time.
const decoy = bcrypt.hashSync('no such user', 12);
const cleanEmail = (v: unknown) => String(v).toLowerCase().trim();

const passwordRule = () => body('password').isString().isLength({ min: 10 }).withMessage('Use at least 10 characters for the password.')
  // bcrypt ignores everything after 72 bytes.
  .custom((v) => Buffer.byteLength(String(v)) <= 72).withMessage('Use a password under 72 characters.');
const emailRule = () => body('email').isString().isEmail().withMessage('Enter a valid email.');
const tokenRule = () => body('token').isString().isLength({ min: 20, max: 100 }).withMessage('This link is not complete. Open it from the email again.');

/** Answers 400 with the first problem. Returns true when the request may continue. */
function valid(req: Request, res: Response): boolean {
  const problem = validationResult(req).array()[0];
  if (problem) res.status(400).json({ error: problem.msg });
  return !problem;
}
/** Email is sent after the answer, so a slow or broken mail server never blocks the page. */
const inBackground = (what: string, work: Promise<void>) => void work.catch((e) => console.error(`[email] ${what} failed: ${e.message}`));

auth.get('/state', async (req, res) => {
  const s = req.session;
  const tenant = s && (await Tenant.findById(s.tenantId));
  const user: SessionUser | null = s
    ? { id: String(s.userId), name: s.name, email: s.email, role: s.role, tenantName: tenant?.name ?? '', emailConfirmed: s.emailConfirmed,
      canEmail: mailReady() || !env.production, platformAdmin: s.platformAdmin, canCreateAds: canCreateAds(s) } : null;
  res.json({ user });
});

/** Each sign-up is a new business with its own tenant. Nobody can join an existing one from here. */
auth.post('/signup', limit(10, 60),
  body('company').isString().trim().isLength({ min: 1, max: 80 }).withMessage('Enter your business name.'),
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('Enter your name.'),
  emailRule(), passwordRule(),
  async (req, res) => {
    if (!valid(req, res)) return;
    const taken = () => void res.status(409).json({ error: 'This email already has an account. Sign in instead.' });
    const { company, name, password } = req.body;
    const email = cleanEmail(req.body.email);
    if (await User.exists({ email })) return taken();
    const passwordHash = await bcrypt.hash(password, 12);
    const tenant = await Tenant.create({ name: company });
    try {
      const user = (await User.create({ tenantId: tenant._id, name, email, passwordHash, role: 'owner' })) as UserDoc;
      signIn(res, user);
      inBackground('confirmation', sendConfirmation(user));
    } catch (e: any) {
      await Tenant.deleteOne({ _id: tenant._id });
      // Two sign-ups with one email at the same moment: the unique index lets only one through.
      if (e?.code === 11000) return taken();
      throw e;
    }
    res.status(201).json({ ok: true });
  });

auth.post('/login', limit(20, 15), emailRule(), body('password').isString().isLength({ min: 1, max: 200 }), async (req, res) => {
  const bad = () => void res.status(401).json({ error: 'Email or password is incorrect.' });
  if (!validationResult(req).isEmpty()) return bad();
  const user = (await User.findOne({ email: cleanEmail(req.body.email) }).select('+passwordHash')) as UserDoc | null;
  const match = await bcrypt.compare(req.body.password, user?.passwordHash ?? decoy);
  if (!user || !match) return bad();
  signIn(res, user);
  res.json({ ok: true });
});

auth.post('/logout', (_req, res) => { signOut(res); res.json({ ok: true }); });

auth.post('/forgot', limit(10, 15), emailRule(), (req, res) => {
  if (!valid(req, res)) return;
  // Same answer, at the same speed, whether or not the account exists.
  inBackground('password reset', sendReset(cleanEmail(req.body.email)));
  res.json({ ok: true });
});

auth.post('/reset', limit(20, 15), tokenRule(), passwordRule(), async (req, res) => {
  if (!valid(req, res)) return;
  const user = await resetPassword(req.body.token, await bcrypt.hash(req.body.password, 12));
  if (!user) return void res.status(410).json({ error: 'This link has expired or was already used. Ask for a new one.' });
  signIn(res, user);
  res.json({ ok: true });
});

auth.post('/confirm', limit(30, 15), tokenRule(), async (req, res) => {
  if (!valid(req, res)) return;
  if (!(await confirmEmail(req.body.token))) return void res.status(410).json({ error: 'This link has expired. Sign in to get a new one.' });
  res.json({ ok: true });
});

auth.post('/confirm/resend', requireUser, limit(5, 15), async (req, res) => {
  const user = (await User.findById(req.session!.userId)) as UserDoc | null;
  if (user && !user.emailConfirmed) inBackground('confirmation', sendConfirmation(user));
  res.json({ ok: true });
});
