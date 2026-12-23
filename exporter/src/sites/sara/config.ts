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

/** รับค่าแบบเดียวกับ Site อื่น */
function envBool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const v = env[name]?.trim().toLowerCase() ?? '';
  if (v === '') return fallback;
  if (['true', '1', 'yes'].includes(v)) return true;
  if (['false', '0', 'no'].includes(v)) return false;
  throw new ConfigError(`${name} must be true/false — got ${JSON.stringify(env[name])}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    baseUrl: new URL(env.SARA_BASE_URL?.trim() || 'https://hotelservices.online').origin,
    headless: envBool(env, 'SARA_HEADLESS', true),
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
