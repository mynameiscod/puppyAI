import mongoose from 'mongoose';
import { createApp } from './app';
import { env } from './env';
import { startWorker } from './jobs/queue';
import { mailReady } from './services/mail';
import { loadSettings } from './services/settings';

async function main() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(env.mongoUrl, { serverSelectionTimeoutMS: 8000 });
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await loadSettings();
  if (env.production && !mailReady()) console.warn('[email] Not set up: people cannot reset a password. Open the Setup page in Puppy.');
  const stopWorker = await startWorker();
  const ready = () => console.log(`API ready on http://localhost:${env.port}`);
  const app = createApp();
  const server = env.production ? app.listen(env.port, ready) : app.listen(env.port, '127.0.0.1', ready);
  const stop = async () => {
    server.close();
    await stopWorker();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((e) => { console.error(`Could not start: ${e.message}`); process.exit(1); });
