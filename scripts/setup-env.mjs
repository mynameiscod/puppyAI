import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) {
  console.log('.env already exists, left unchanged.');
} else {
  const secret = () => randomBytes(32).toString('base64');
  const text = readFileSync('.env.example', 'utf8')
    .replace(/^JWT_SECRET=$/m, `JWT_SECRET=${secret()}`)
    .replace(/^TOKEN_KEY=$/m, `TOKEN_KEY=${secret()}`);
  writeFileSync('.env', text);
  console.log('Created .env with fresh secrets. Add your Meta and Google keys to it.');
}
