import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@puppy/shared';
import { env } from '../env';
import { User, type Id, type UserDoc } from '../models';

export interface Session { userId: Id; tenantId: Id; name: string; email: string; role: Role; emailConfirmed: boolean; platformAdmin: boolean }
declare global { namespace Express { interface Request { session?: Session } } }

const COOKIE = 'puppy_session';
const WEEK = 7 * 24 * 60 * 60;
const cookie = { httpOnly: true, sameSite: 'lax', secure: env.appUrl.startsWith('https:'), path: '/' } as const;

export const signIn = (res: Response, user: Pick<UserDoc, '_id' | 'sessionVersion'>) =>
  res.cookie(COOKIE, jwt.sign({ v: user.sessionVersion }, env.jwtSecret, { subject: String(user._id), expiresIn: WEEK, algorithm: 'HS256' }), { ...cookie, maxAge: WEEK * 1000 });
export const signOut = (res: Response) => res.clearCookie(COOKIE, cookie);

/** Reads the user from the database each time, so a role change takes effect at once. */
export const loadSession = async (req: Request, _res: Response, next: NextFunction) => {
  const token = req.cookies?.[COOKIE];
  if (!token) return next();
  let claims: jwt.JwtPayload;
  try { claims = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload; } catch { return next(); }
  const user = await User.findById(claims.sub);
  if (user && user.sessionVersion === (claims.v ?? 0)) req.session = { userId: user._id, tenantId: user.tenantId, name: user.name, email: user.email, role: user.role as Role, emailConfirmed: user.emailConfirmed, platformAdmin: user.platformAdmin };
  next();
};

export const requireUser: RequestHandler = (req, res, next) =>
  req.session ? next() : void res.status(401).json({ error: 'Please sign in.' });
export const requireOwner: RequestHandler = (req, res, next) =>
  req.session?.role === 'owner' ? next() : void res.status(403).json({ error: 'Only the owner can change connections.' });

/** Off until someone turns it on in Setup. */
export const AD_CREATION_OPEN = 'AD_CREATION_OPEN';
export const adCreationOpen = () => env.key(AD_CREATION_OPEN) === 'on';
/** Asked on every request, so turning it off in Setup stops customers at once. */
export const canCreateAds = (s: Session) => s.role === 'owner' && (s.platformAdmin || adCreationOpen());
export const requireAdCreator: RequestHandler = (req, res, next) =>
  req.session && canCreateAds(req.session) ? next() : void res.status(403).json({ error: 'Ad creation is not open for your workspace yet.' });

/** Customers get the same answer as for a page that does not exist. */
export const requirePlatformAdmin: RequestHandler = (req, res, next) =>
  req.session?.platformAdmin ? next() : void res.status(404).json({ error: 'Not found.' });

/** Another site cannot set this header without a CORS check, which this API never allows. */
export const blockCrossSite: RequestHandler = (req, res, next) =>
  ['GET', 'HEAD'].includes(req.method) || req.get('X-Puppy') === '1' ? next() : void res.status(403).json({ error: 'Request blocked.' });
