import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import os from 'node:os';

process.env.JWT_SECRET = 'test-secret';
process.env.TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.META_APP_ID = 'meta-app';
process.env.META_APP_SECRET = 'meta-secret';
process.env.GOOGLE_CLIENT_ID = 'google-client';
process.env.GOOGLE_CLIENT_SECRET = 'google-secret';
process.env.GOOGLE_ADS_DEVELOPER_TOKEN = 'dev-token';
process.env.MEDIA_DIR = os.tmpdir() + `/puppy-test-media-${process.pid}`;

let mongo: MongoMemoryServer;
export async function startDb() {
  mongo = await MongoMemoryServer.create();
  // The driver loads os with import(), which Jest blocks. It then hides the failure and sends an empty handshake.
  await mongoose.connect(mongo.getUri(), { runtimeAdapters: { os } });
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}
export async function stopDb() { await mongoose.disconnect(); await mongo?.stop(); }
export async function clearDb() { await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({}))); }

/** Answers each outgoing call from a list of [url part, body, status]. Anything unexpected fails the test. */
export function stubFetch(routes: [match: string, body: unknown, status?: number][]) {
  return jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = decodeURIComponent(String(input));
    const hit = routes.find(([match]) => url.includes(match));
    if (!hit) throw new Error(`Unexpected request: ${url}`);
    if (hit[1] instanceof Response) return hit[1].clone();
    return new Response(JSON.stringify(hit[1]), { status: hit[2] ?? 200 });
  });
}
