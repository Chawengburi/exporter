import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
loadDotenv({ path: path.join(PROJECT_ROOT, '.env'), quiet: true }); // shell env > exporter/.env > ค่า default (เหมือน Site อื่น)

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** ค่าที่ไม่เป็นความลับ — credential แยกไว้ที่ {@link loadCredentials} (แบบเดียวกับ Site อื่น) */
export type Config = {
  readonly baseUrl: string;
  readonly headless: boolean;
  readonly timeoutMs: number;
  readonly dataDir: string;
};
export type Credentials = { readonly username: string; readonly password: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const headless = env.SARA_HEADLESS?.trim().toLowerCase() || 'true';
  if (headless !== 'true' && headless !== 'false') throw new ConfigError(`SARA_HEADLESS must be true/false — got ${JSON.stringify(env.SARA_HEADLESS)}`);
  return {
    baseUrl: new URL(env.SARA_BASE_URL?.trim() || 'https://hotelservices.online').origin,
    headless: headless === 'true',
    timeoutMs: 45_000,
    dataDir: path.join(PROJECT_ROOT, 'data'),
  };
}

export function loadCredentials(env: NodeJS.ProcessEnv = process.env): Credentials {
  const username = env.SARA_USERNAME?.trim() ?? '';
  const password = env.SARA_PASSWORD?.trim() ?? '';
  const missing = [username === '' ? 'SARA_USERNAME' : '', password === '' ? 'SARA_PASSWORD' : ''].filter((n) => n !== '');
  if (missing.length > 0) throw new ConfigError(`${missing.join(' and ')} not set — fill them in ${path.join(PROJECT_ROOT, '.env')}`);
  return { username, password };
}
