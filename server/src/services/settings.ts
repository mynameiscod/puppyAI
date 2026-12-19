import { savedKeys } from '../env';
import { Setting } from '../models';
import { open, seal } from './crypto';

const context = (name: string) => `setting:${name}`;

export async function loadSettings(): Promise<void> {
  const rows = await Setting.find({});
  savedKeys.clear();
  for (const row of rows) savedKeys.set(String(row._id), open(row.sealed, context(String(row._id))));
}

export async function saveSettings(values: Record<string, string>): Promise<void> {
  await Setting.bulkWrite(Object.entries(values).map(([name, value]) => ({
    updateOne: { filter: { _id: name }, update: { $set: { sealed: seal(value, context(name)) } }, upsert: true },
  })));
  for (const [name, value] of Object.entries(values)) savedKeys.set(name, value);
}
