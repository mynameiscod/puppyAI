import { createHash, randomBytes } from 'node:crypto';
import { env } from '../env';
import { EmailToken, User, type EmailTokenDoc, type UserDoc } from '../models';
import { sendMail } from './mail';

type Purpose = 'reset' | 'confirm';
const LIFETIME: Record<Purpose, number> = { reset: 60 * 60_000, confirm: 7 * 24 * 60 * 60_000 };
const MAX_OPEN_LINKS = 3;

/** Only the hash is stored, so a copy of the database cannot be used to take over an account. */
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

async function createLink(user: UserDoc, purpose: Purpose): Promise<string | null> {
  // Stops someone filling another person's inbox. Links already sent keep working.
  if (await EmailToken.countDocuments({ userId: user._id, purpose, expiresAt: { $gt: new Date() } }) >= MAX_OPEN_LINKS) return null;
  const token = randomBytes(32).toString('base64url');
  await EmailToken.create({ _id: hash(token), userId: user._id, email: user.email, purpose, expiresAt: new Date(Date.now() + LIFETIME[purpose]) });
  // After "#", so the token never reaches server logs or other sites.
  return `${env.appUrl}/${purpose}#${token}`;
}

export async function sendConfirmation(user: UserDoc): Promise<void> {
  const link = await createLink(user, 'confirm');
  if (!link) return;
  await sendMail({
    to: user.email, subject: 'Confirm your email for Puppy Ads AI', link, button: 'Confirm my email',
    intro: `Hello ${user.name}, please confirm that this is your email address.`,
    note: 'This link works for 7 days. If you did not create a Puppy account, you can ignore this email.',
  });
}

export async function sendReset(email: string): Promise<void> {
  const user = (await User.findOne({ email })) as UserDoc | null;
  const link = user && (await createLink(user, 'reset'));
  if (!user || !link) return;
  await sendMail({
    to: user.email, subject: 'Choose a new Puppy Ads AI password', link, button: 'Choose a new password',
    intro: `Hello ${user.name}, we received a request to change your Puppy password.`,
    note: 'This link works once, for one hour. If you did not ask for this, ignore this email and your password stays the same.',
  });
}

const open = (token: string, purpose: Purpose) => ({ _id: hash(token), purpose, expiresAt: { $gt: new Date() } });

/** Opening the link twice is harmless, and some mail apps open links before the person does. So it is not used up. */
export async function confirmEmail(token: string): Promise<boolean> {
  const found = (await EmailToken.findOne(open(token, 'confirm'))) as EmailTokenDoc | null;
  if (!found) return false;
  const { matchedCount } = await User.updateOne({ _id: found.userId, email: found.email }, { emailConfirmed: true });
  return matchedCount === 1;
}

export async function resetPassword(token: string, passwordHash: string): Promise<UserDoc | null> {
  // Deleting and reading in one step means two requests with the same link cannot both succeed.
  const found = (await EmailToken.findOneAndDelete(open(token, 'reset'))) as EmailTokenDoc | null;
  if (!found) return null;
  const user = (await User.findOneAndUpdate(
    { _id: found.userId, email: found.email },
    // Raising the version ends every session opened with the old password. Using the link also proves the email is theirs.
    { $set: { passwordHash, emailConfirmed: true }, $inc: { sessionVersion: 1 } },
    { returnDocument: 'after' },
  )) as UserDoc | null;
  await EmailToken.deleteMany({ userId: found.userId, purpose: 'reset' });
  return user;
}
