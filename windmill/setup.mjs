#!/usr/bin/env node
/**
 * Sets Windmill up to run HotelTime and FoodStory every day (and SARA once `saraScheduledFrom` in exporter/src/core/rounds.json holds a date) — replaces clicking through the web UI as in INSTALL.md steps 4–6 (step 3, `docker compose up -d`, still comes first)
 * (ticket 03 of exporter-ubuntu-deploy · FoodStory: ticket 04 of exporter-foodstory-scheduled-daily)
 *
 *   node windmill/setup.mjs                 <- after `docker compose up -d` · safe to re-run (nothing changed = nothing touched)
 *   node windmill/setup.mjs --base http://127.0.0.1:18000
 *   node windmill/setup.mjs --enable-all   (also switches ON every schedule that should run but was left off)
 *
 * Does 4 things through the REST API (tested against Windmill CE 1.815.0, pinned in .env.example):
 *  1. Changes the admin@windmill.dev password from the default `changeme` to a random one, kept in windmill/.admin-password (600, not in git) —
 *     the file is written first and the password changed afterwards (changed but file not written = locked out) · if the file exists but the password is still changeme, use the password in the file
 *  2. one worker group per Site: "custom" listens on the tag `chromium` (HotelTime + its pipeline), "custom_fs" on `chromium-foodstory` (FoodStory + its pipeline), "custom_sara" on `chromium-sara` (SARA) — each has Chromium + the exporter/ mount
 *  3. the scripts `u/<who set it up>/pms_export_round`, `foodstory_export_round`, `sara_export_round` (while SARA is switched on), the pipeline jobs and the retired ones (stubs) — content from windmill/scripts/*.sh
 *     (edit the file in the repo and re-run = a new version is deployed)
 *  4. schedules (Asia/Bangkok) — what runs and which are enabled is decided in plan.mjs (fixed rounds for every Site; the old schedules are only switched off) — jobs of one Site queue one after another on that Site's worker — permissioned_as is always the user who runs this script (a trap noted in INSTALL.md §6: if the original user
 *     was deleted the schedule fails silently — re-running fixes it)
 *
 * Never prints tokens/passwords to the screen
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { desiredSchedules, FOODSTORY_ROUND_HOURS, FOODSTORY_TAG, HOTELTIME_TAG, renderScript, HOTELTIME_ROUND_HOURS, SARA_ROUND_HOURS, SARA_SCHEDULED, SARA_TAG, wantedJobs } from './plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PASSWORD_FILE = path.join(HERE, '.admin-password');
// a machine whose admin email has been changed sets WM_ADMIN_EMAIL=... when running this · a new machine uses Windmill's default
const ADMIN_EMAIL = process.env.WM_ADMIN_EMAIL ?? 'admin@windmill.dev';
const DEFAULT_PASSWORD = 'changeme';
const WORKSPACE = 'admins';
// worker group (as Windmill names it in its configs) -> the tag it listens on · docker-compose.yml: windmill_worker_custom (WORKER_GROUP=custom), windmill_worker_custom_fs (custom_fs) and windmill_worker_custom_sara (custom_sara)
const WORKER_GROUPS = [
  { group: 'worker__custom', label: 'custom', tag: HOTELTIME_TAG },
  { group: 'worker__custom_fs', label: 'custom_fs', tag: FOODSTORY_TAG },
  // set even while SARA is switched off: a worker group without a tag of its own takes Windmill's general jobs
  { group: 'worker__custom_sara', label: 'custom_sara', tag: SARA_TAG },
];
const TIMEZONE = 'Asia/Bangkok';
// What to run (scripts, schedules, which are enabled) is plain data in plan.mjs — tested without Windmill
const PIPELINE_ENV = path.join(HERE, '..', 'pipeline', '.env');
const FS_PIPELINE_ENV = path.join(HERE, '..', 'fs-pipeline', '.env');
const SARA_PIPELINE_ENV = path.join(HERE, '..', 'sara-pipeline', '.env');

class SetupError extends Error {}

function baseUrl() {
  const i = process.argv.indexOf('--base');
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1].replace(/\/$/, '');
  // WM_PORT: the environment first, then windmill/.env (docker compose reads from the same place) — accepts "9000" / '9000' / export WM_PORT=9000
  const env = existsSync(path.join(HERE, '.env')) ? readFileSync(path.join(HERE, '.env'), 'utf8') : '';
  const port = process.env.WM_PORT ?? /^(?:export\s+)?WM_PORT=["']?(\d+)["']?\s*$/m.exec(env)?.[1] ?? '8000';
  return `http://127.0.0.1:${port}`;
}
const BASE = baseUrl();

async function call(method, route, { token, body, okStatuses = [200, 201] } = {}) {
  const res = await fetch(`${BASE}/api${route}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!okStatuses.includes(res.status)) {
    throw new SetupError(`Windmill answered ${res.status} at ${method} ${route}: ${text.slice(0, 200)}`);
  }
  return text;
}
const json = async (method, route, opts) => JSON.parse(await call(method, route, opts));

async function waitForServer() {
  const deadline = Date.now() + 180_000; // on the first start, the db + migration can take minutes
  for (;;) {
    try {
      const v = await call('GET', '/version');
      return v.trim();
    } catch {
      if (Date.now() > deadline) throw new SetupError(`Could not reach Windmill at ${BASE} within 3 minutes — is it running? (cd windmill && docker compose ps)`);
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }
}

async function login(password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password }),
  });
  return res.ok ? (await res.text()).trim() : null;
}

/** Returns the admin token together with a non-default password — creates/uses .admin-password */
async function adminToken(report) {
  // an empty file = no password (|| not ??) · force 600 every time — the error messages below tell a person to create the file themselves, which would give 644
  const saved = existsSync(PASSWORD_FILE) ? readFileSync(PASSWORD_FILE, 'utf8').trim() || null : null;
  if (existsSync(PASSWORD_FILE)) chmodSync(PASSWORD_FILE, 0o600);
  if (saved) {
    const token = await login(saved);
    if (token) return token;
  }
  const fresh = await login(DEFAULT_PASSWORD);
  if (!fresh) {
    throw new SetupError(
      saved
        ? `Could not log in as ${ADMIN_EMAIL} with the password in windmill/.admin-password — did someone change the password in the web UI? Put the current password in that file (a single line) and run again`
        : `The password of ${ADMIN_EMAIL} is no longer the default, but there is no windmill/.admin-password file — put the current password in that file (a single line) and run again`,
    );
  }
  // the password is still changeme: use the password in the file if there is one (a previous run wrote the file but failed to set the password), otherwise generate a new one and write the file first
  const password = saved ?? randomBytes(24).toString('base64url');
  if (!saved) writeFileSync(PASSWORD_FILE, `${password}\n`, { mode: 0o600 }); // an empty file can be overwritten — there is no password in it
  await call('POST', '/users/setpassword', { token: fresh, body: { password } });
  const token = await login(password);
  if (!token) throw new SetupError('Changed the admin password but could not log in with the new one — take a screenshot of this screen and send it to the administrator');
  report('Changed the admin password from the default — the new password is in windmill/.admin-password (read it with: cat windmill/.admin-password)');
  return token;
}

/** A tag that is not one of Windmill's built-ins must be declared in the instance settings before a worker group can listen on it */
async function ensureCustomTag(token, tag, report) {
  const known = (await json('GET', '/workers/custom_tags', { token })) ?? [];
  if (known.includes(tag)) return;
  const current = (await json('GET', '/settings/global/custom_tags', { token })) ?? [];
  const list = Array.isArray(current) ? current : [];
  if (!list.includes(tag)) await call('POST', '/settings/global/custom_tags', { token, body: { value: [...list, tag] } });
  report(`declared the worker tag ${tag}`);
}

async function ensureWorkerTag(token, { group, label, tag }, report) {
  // add the missing tag, without overwriting other tags/values the administrator added in the web UI
  const current = await json('GET', `/configs/get/${group}`, { token });
  const tags = current?.worker_tags ?? [];
  if (tags.includes(tag)) return;
  await ensureCustomTag(token, tag, report);
  const keep = Object.fromEntries(Object.entries(current ?? {}).filter(([, v]) => v !== null));
  await call('POST', `/configs/update/${group}`, { token, body: { ...keep, worker_tags: [...tags, tag] } });
  report(`the worker group "${label}" now listens on the tag ${tag}`);
}

async function ensureScript(token, scriptPath, job, report) {
  const content = renderScript(readFileSync(path.join(HERE, 'scripts', `${job.name}.sh`), 'utf8'));
  const wanted = { path: scriptPath, summary: job.summary, description: '', content, language: 'bash', tag: job.tag ?? HOTELTIME_TAG, ...(job.timeout ? { timeout: job.timeout } : {}) };
  const exists = await json('GET', `/w/${WORKSPACE}/scripts/exists/p/${scriptPath}`, { token });
  if (!exists) {
    await call('POST', `/w/${WORKSPACE}/scripts/create`, { token, body: wanted });
    report(`Created the script ${scriptPath}`);
    return;
  }
  const current = await json('GET', `/w/${WORKSPACE}/scripts/get/p/${scriptPath}`, { token });
  if (current.content === content && current.summary === job.summary && current.language === 'bash' && current.tag === (job.tag ?? HOTELTIME_TAG) && (current.timeout ?? null) === (job.timeout ?? null)) return;
  await call('POST', `/w/${WORKSPACE}/scripts/create`, { token, body: { ...wanted, parent_hash: current.hash } });
  report(`Deployed a new version of the script ${scriptPath} (the content or summary in the repo changed)`);
}

/** Returns 'left-off' when the schedule should run but a person switched it off and `enableAll` is not set (the caller lists those); undefined otherwise */
async function ensureSchedule(token, schedulePath, scriptPath, cron, summary, who, enabled, create, report, enableAll) {
  const exists = await json('GET', `/w/${WORKSPACE}/schedules/exists/${schedulePath}`, { token });
  if (!exists) {
    if (!create) return; // off and never registered: nothing to do
    await call('POST', `/w/${WORKSPACE}/schedules/create`, {
      token,
      body: { path: schedulePath, schedule: cron, timezone: TIMEZONE, script_path: scriptPath, is_flow: false, args: {}, enabled, summary },
    });
    report(`Set the schedule of ${schedulePath}: ${cron} (${TIMEZONE})${enabled ? '' : ' — switched off'}`);
    return;
  }
  const current = await json('GET', `/w/${WORKSPACE}/schedules/get/${schedulePath}`, { token });
  if (current.schedule !== cron || current.timezone !== TIMEZONE || current.permissioned_as !== `u/${who}` || (current.summary ?? '') !== summary) {
    await call('POST', `/w/${WORKSPACE}/schedules/update/${schedulePath}`, { token, body: { schedule: cron, timezone: TIMEZONE, args: {}, summary } });
    report(`Updated the schedule of ${schedulePath}: ${cron} (${TIMEZONE}) · bound to user ${who}`);
  }
  // A schedule that must NOT run (retired) is switched off. One that should run but was switched off by a person is LEFT off (ADR-0017: "pause in the Windmill UI" must survive an update)
  // and listed at the end so it is never silent — `--enable-all` turns every schedule that should run back on.
  if (Boolean(current.enabled) === enabled) return;
  if (enabled && !enableAll) return 'left-off';
  await call('POST', `/w/${WORKSPACE}/schedules/setenabled/${schedulePath}`, { token, body: { enabled } });
  report(`${enabled ? 'Enabled' : 'Switched off'} the schedule of ${schedulePath}`);
}

async function main() {
  const changes = [];
  const report = (line) => {
    changes.push(line);
    console.log(`   ✔ ${line}`);
  };
  console.log(`Setting up Windmill at ${BASE}`);
  console.log(`   Windmill ${await waitForServer()}`);
  const token = await adminToken(report);
  const who = (await json('GET', `/w/${WORKSPACE}/users/whoami`, { token })).username;
  for (const g of WORKER_GROUPS) await ensureWorkerTag(token, g, report);
  const pipelineInstalled = existsSync(PIPELINE_ENV);
  if (!pipelineInstalled) console.log('   - skipping the data pipeline jobs (pipeline/.env not found: install the pipeline bundle, then run this command again)');
  const fsPipelineInstalled = existsSync(FS_PIPELINE_ENV);
  if (!fsPipelineInstalled) console.log('   - skipping the FoodStory pipeline job (fs-pipeline/.env not found: install the FoodStory pipeline bundle, then run this command again)');
  const saraPipelineInstalled = existsSync(SARA_PIPELINE_ENV);
  if (SARA_SCHEDULED && !saraPipelineInstalled) console.log('   - skipping the SARA pipeline job (sara-pipeline/.env not found: install the SARA pipeline bundle, then run this command again)');
  const wanted = desiredSchedules({ pipelineInstalled, fsPipelineInstalled, saraPipelineInstalled });
  const enableAll = process.argv.includes('--enable-all');
  const leftOff = [];
  if (!SARA_SCHEDULED) console.log('   - SARA is switched off (saraScheduledFrom in exporter/src/core/rounds.json is null): no SARA job is registered');
  const deploy = wantedJobs({ pipelineInstalled, fsPipelineInstalled, saraPipelineInstalled });
  // a job with schedules but not in `deploy` is switched off (SARA): its script is not deployed, a schedule left from before is switched off
  for (const job of new Set([...deploy, ...wanted.map((d) => d.job)])) {
    const scriptPath = `u/${who}/${job.name}`;
    if (deploy.includes(job)) await ensureScript(token, scriptPath, job, report);
    // the first schedule of a job keeps the script's own path; the others get `<script path>_<suffix>`
    for (const d of wanted.filter((x) => x.job === job)) {
      const path_ = d.suffix === undefined ? scriptPath : `${scriptPath}_${d.suffix}`;
      if ((await ensureSchedule(token, path_, scriptPath, d.cron, d.summary, who, d.enabled, d.create, report, enableAll)) === 'left-off') leftOff.push(path_);
    }
  }
  console.log(changes.length === 0 ? '   ✔ Nothing changed — everything is already set up' : `   Changed ${changes.length} thing(s)`);
  console.log(`   see the run history at ${BASE}/runs (log in as ${ADMIN_EMAIL})`);
  console.log(`   HotelTime runs in rounds (ADR-0014/0017): ${HOTELTIME_ROUND_HOURS.map((x) => `${x}:00`).join(', ')} — FoodStory: ${FOODSTORY_ROUND_HOURS.map((x) => `${x}:00`).join(', ')}${SARA_SCHEDULED ? ` — SARA: ${SARA_ROUND_HOURS.map((x) => `${x}:00`).join(', ')}` : ''} · each has a retry 30 minutes later; the old noon/15:00/18:00 and snapshot-slot schedules are switched off`);
  console.log('   To pause a round, disable its schedule in the Windmill UI (there is no switch in exporter/.env) — setup leaves a schedule that a person switched off as it is');
  if (leftOff.length > 0) {
    console.log(`   ⚠ Left switched off as found (${leftOff.length}): ${leftOff.join(', ')}`);
    console.log('     These do NOT run. If that is not what you want: node windmill/setup.mjs --enable-all');
  }
}

try {
  await main();
} catch (err) {
  console.error(`   ✘ ${err instanceof SetupError ? err.message : `Setting up Windmill failed: ${err?.message ?? err}`}`);
  console.error('     Fix it and re-run the same command — what has already been set up will not be repeated');
  process.exitCode = 1;
}
