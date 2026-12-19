import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@puppy/shared';
import { env } from '../env';
import { User, type Id } from '../models';

export interface Session { userId: Id; tenantId: Id; name: string; email: string; role: Role }
declare global { namespace Express { interface Request { session?: Session } } }

const COOKIE = 'puppy_session';
const WEEK = 7 * 24 * 60 * 60;
const cookie = { httpOnly: true, sameSite: 'lax', secure: env.appUrl.startsWith('https:'), path: '/' } as const;

export const signIn = (res: Response, userId: Id) =>
  res.cookie(COOKIE, jwt.sign({}, env.jwtSecret, { subject: String(userId), expiresIn: WEEK, algorithm: 'HS256' }), { ...cookie, maxAge: WEEK * 1000 });
export const signOut = (res: Response) => res.clearCookie(COOKIE, cookie);

/** Reads the user from the database each time, so a role change takes effect at once. */
export const loadSession = async (req: Request, _res: Response, next: NextFunction) => {
  const token = req.cookies?.[COOKIE];
  if (!token) return next();
  let id: string | undefined;
  try { id = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }).sub as string; } catch { return next(); }
  const user = await User.findById(id);
  if (user) req.session = { userId: user._id, tenantId: user.tenantId, name: user.name, email: user.email, role: user.role as Role };
  next();
};

export const requireUser: RequestHandler = (req, res, next) =>
  req.session ? next() : void res.status(401).json({ error: 'Please sign in.' });
export const requireOwner: RequestHandler = (req, res, next) =>
  req.session?.role === 'owner' ? next() : void res.status(403).json({ error: 'Only the owner can change connections.' });

/** Another site cannot set this header without a CORS check, which this API never allows. */
export const blockCrossSite: RequestHandler = (req, res, next) =>
  ['GET', 'HEAD'].includes(req.method) || req.get('X-Puppy') === '1' ? next() : void res.status(403).json({ error: 'Request blocked.' });
