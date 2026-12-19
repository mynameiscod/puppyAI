import bcrypt from 'bcrypt';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { body, validationResult } from 'express-validator';
import type { SessionUser } from '@puppy/shared';
import { signIn, signOut } from '../middleware/auth';
import { Tenant, User } from '../models';

export const auth = Router();
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });
// Compared against when the email is unknown, so both cases take the same time.
const decoy = bcrypt.hashSync('no such user', 12);

auth.get('/state', async (req, res) => {
  const s = req.session;
  const tenant = s && (await Tenant.findById(s.tenantId));
  const user: SessionUser | null = s ? { id: String(s.userId), name: s.name, email: s.email, role: s.role, tenantName: tenant?.name ?? '' } : null;
  res.json({ user, needsSetup: !user && !(await User.exists({})) });
});

auth.post('/setup', limiter,
  body('company').isString().trim().isLength({ min: 1, max: 80 }).withMessage('Enter your business name.'),
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('Enter your name.'),
  body('email').isEmail().withMessage('Enter a valid email.'),
  // bcrypt ignores everything after 72 bytes.
  body('password').isString().isLength({ min: 10 }).withMessage('Use at least 10 characters for the password.')
    .custom((v) => Buffer.byteLength(String(v)) <= 72).withMessage('Use a password under 72 characters.'),
  async (req, res) => {
    const problem = validationResult(req).array()[0];
    if (problem) return void res.status(400).json({ error: problem.msg });
    const closed = () => void res.status(409).json({ error: 'This workspace is already set up. Sign in instead.' });
    if (await User.exists({})) return closed();
    const { company, name, email, password } = req.body;
    const passwordHash = await bcrypt.hash(password, 12);
    let tenant;
    try {
      tenant = await Tenant.create({ name: company, setupKey: 'primary' });
    } catch (e: any) {
      if (e?.code !== 11000) throw e;
      return closed();
    }
    try {
      const user = await User.create({ tenantId: tenant._id, name, email, passwordHash, role: 'owner' });
      signIn(res, user._id);
    } catch (e) {
      // Otherwise the setup key would stay taken with nobody able to sign in.
      await Tenant.deleteOne({ _id: tenant._id });
      throw e;
    }
    res.status(201).json({ ok: true });
  });

auth.post('/login', limiter, body('email').isEmail(), body('password').isString().isLength({ min: 1, max: 200 }), async (req, res) => {
  const bad = () => void res.status(401).json({ error: 'Email or password is incorrect.' });
  if (!validationResult(req).isEmpty()) return bad();
  const user = await User.findOne({ email: String(req.body.email).toLowerCase().trim() }).select('+passwordHash');
  const match = await bcrypt.compare(req.body.password, user?.passwordHash ?? decoy);
  if (!user || !match) return bad();
  signIn(res, user._id);
  res.json({ ok: true });
});

auth.post('/logout', (_req, res) => { signOut(res); res.json({ ok: true }); });
