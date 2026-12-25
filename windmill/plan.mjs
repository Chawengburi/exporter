/**
 * What Windmill should run, as plain data — separated from `setup.mjs` (which talks to the REST API) so it can be tested without Windmill (exporter/test/windmill-plan.test.ts)
 *
 * Since ADR-0017 there is ONE regime and no switch in `.env`: HotelTime and FoodStory run the six extraction rounds (04–23; 04 is a trial), each with a retry 30 minutes later, and each Site's
 * pipeline follows every round. The old schedules (HotelTime noon / 15:00 / 18:00 / the 06:00 and 23:00 snapshot slots and their pipeline schedules, FoodStory noon / 15:00 / 18:00) are **retired**:
 * they stay in the lists below only so `setup.mjs` switches off a copy that already exists on a machine (it never deletes), and they are never created or enabled. To pause a round, disable its schedule in the Windmill UI.
 * SARA (exporter-sara) runs the same six rounds, but only once its one switch in rounds.json is on ({@link saraSwitch}) · its pipeline follows them once its bundle is installed ({@link SARA_PIPELINE_JOBS}).
 */
import { readFileSync } from 'node:fs';

// The round hours live in ONE file shared with the exporter (exporter/src/core/rounds.json) — nothing here repeats them; the round scripts get them from `renderScript` below
const ROUNDS = JSON.parse(readFileSync(new URL('../exporter/src/core/rounds.json', import.meta.url), 'utf8'));
export const HOTELTIME_ROUND_HOURS = ROUNDS.hoteltime;
// 04:00 is a trial round since 2026-12-17 (owner's decision; 4h-rounds ticket 11 still lacks a night-audit result) — to switch it off, disable its schedules in the Windmill UI
export const FOODSTORY_ROUND_HOURS = ROUNDS.foodstory;
export const SARA_ROUND_HOURS = ROUNDS.sara;

/** SARA's one switch (`saraScheduledFrom` in rounds.json, also read by `exporter status`): null or absent = off, a date = on · anything else stops the setup instead of being guessed (the same rule as `assertRoundsFile` in run-planner.ts, which this plain-JS file cannot import) */
export function saraSwitch(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)) return true;
  throw new Error(`saraScheduledFrom in exporter/src/core/rounds.json must be null or a date (YYYY-MM-DD), not ${JSON.stringify(value)}`);
}
export const SARA_SCHEDULED = saraSwitch(ROUNDS.saraScheduledFrom);

/** The Windmill script as deployed: the repo file with the round-hour placeholders filled in from rounds.json (so the shell loops cannot drift from the code) */
export const renderScript = (content) =>
  Object.entries({ HOTELTIME: HOTELTIME_ROUND_HOURS, FOODSTORY: FOODSTORY_ROUND_HOURS, SARA: SARA_ROUND_HOURS }).reduce((text, [site, hours]) => text.replaceAll(`@${site}_ROUND_HOURS@`, hours.join(' ')), content);

// Crons of the RETIRED schedules (ADR-0017) — kept only so setup.mjs can find and switch off a copy that already exists on a machine
const DAILY_CRON = '0 0 12 * * *';
const CATCHUP_CRON = '0 0 15,18 * * *';
// Time cap of the FoodStory job (seconds), set on the script itself rather than relying on Windmill's default · 1200 (20 min), decided 2026-12-17: measured runs take 3–5 minutes
// (slowest seen 12.3 minutes, 2026-12-11) and the Chromium worker is a single one that HotelTime rounds queue behind, so a hung FoodStory job must not hold it for an hour
export const FOODSTORY_TIMEOUT_S = 1200;
// Job tags = which Chromium worker group runs the job (decided 2026-12-17): HotelTime and FoodStory each have a worker of their own, so one Site never queues behind the other
// and a cadence of 1-2 hours stays possible. A job without `tag` runs on HOTELTIME_TAG. Jobs of one Site still run one at a time (one worker per tag).
export const HOTELTIME_TAG = 'chromium';
export const FOODSTORY_TAG = 'chromium-foodstory';
export const SARA_TAG = 'chromium-sara';
// Time cap of a SARA round: 10 minutes. Measured on the real site 2026-12-23: 5 seconds for one report, 18-20 seconds for round 23's seven. One stuck step waits 45 seconds at most, so the cap leaves room
// for a dozen of them, ends well before the :30 retry, and the 23:30 retry ends before midnight (unless a hung SARA pipeline run holds the worker: its cap is PIPELINE_TIMEOUT_S).
export const SARA_TIMEOUT_S = 600;
// Data pipeline (hoteltime-schema) timeout: 1 hour
export const PIPELINE_TIMEOUT_S = 3600;
const dot = (hhmm) => hhmm.replace(':', '.');
const cronAt = (hh, minute) => `0 ${minute} ${Number(hh)} * * *`;
/** One schedule per round and a retry 30 minutes later · the first one keeps the script's own path (no suffix) */
const roundSchedules = (system, hours) =>
  hours.flatMap((hh, i) => [
    { ...(i === 0 ? {} : { suffix: `r${hh}` }), cron: cronAt(hh, 0), summary: `[Exporter] ${system} (${hh}.00) Extraction round` },
    { suffix: `r${hh}retry`, cron: cronAt(hh, 30), summary: `[Exporter] ${system} (${hh}.30) Extraction round, retry` },
  ]);

/**
 * Naming of what the Windmill UI shows (the "summary"): `[<tool>] <system> (<times>) <what it does>` — sorted by name the list groups by tool, system, then time of day.
 * NEVER rename `name` (it is the path of the script and of its schedule: a new path would create a second copy while the old schedule keeps running).
 * Each schedule: `retired` = an old schedule that is only switched off (never created, never enabled).
 */
export const JOBS = [
  { name: 'pms_export_daily', summary: '[Exporter] HotelTime (12.00) Daily', schedules: [{ cron: DAILY_CRON, retired: true }] },
  { name: 'pms_export_daily_catchup', summary: '[Exporter] HotelTime (15.00, 18.00) Catch-up', schedules: [{ cron: CATCHUP_CRON, retired: true }] },
  // FoodStory's old schedules are RETIRED (ADR-0017): kept in this list only so `setup.mjs` switches off a copy that already exists on a machine (it never deletes) — never created again, never enabled
  { name: 'foodstory_export_daily', summary: '[Exporter] FoodStory (12.00) Daily', timeout: FOODSTORY_TIMEOUT_S, tag: FOODSTORY_TAG, schedules: [{ cron: DAILY_CRON, retired: true }] },
  { name: 'foodstory_export_daily_catchup', summary: '[Exporter] FoodStory (15.00, 18.00) Catch-up', timeout: FOODSTORY_TIMEOUT_S, tag: FOODSTORY_TAG, schedules: [{ cron: CATCHUP_CRON, retired: true }] },
  // FoodStory extraction rounds (ADR-0017): the same hours as HotelTime without 04:00, one script, a retry 30 minutes later, always on (no .env switch — pause in the Windmill UI)
  {
    name: 'foodstory_export_round',
    summary: '[Exporter] FoodStory (08.00–23.00) Extraction rounds',
    timeout: FOODSTORY_TIMEOUT_S,
    tag: FOODSTORY_TAG,
    schedules: roundSchedules('FoodStory', FOODSTORY_ROUND_HOURS),
  },
  // Extra HotelTime snapshot rounds (ADR-0013) — RETIRED (ADR-0017): the command `--snapshot-slot` no longer exists
  {
    name: 'pms_export_snapshot_0600',
    summary: '[Exporter] HotelTime (06.00, 06.30) Extra snapshots',
    schedules: [
      { cron: '0 0 6 * * *', retired: true, summary: '[Exporter] HotelTime (06.00) Extra snapshots' },
      { suffix: 'retry', cron: '0 30 6 * * *', retired: true, summary: '[Exporter] HotelTime (06.30) Extra snapshots, retry' },
    ],
  },
  {
    name: 'pms_export_snapshot_2300',
    summary: '[Exporter] HotelTime (23.00, 23.30) Extra snapshots',
    schedules: [
      { cron: '0 0 23 * * *', retired: true, summary: '[Exporter] HotelTime (23.00) Extra snapshots' },
      { suffix: 'retry', cron: '0 30 23 * * *', retired: true, summary: '[Exporter] HotelTime (23.30) Extra snapshots, retry' },
    ],
  },
  // Extraction rounds (ADR-0014): ONE script, a schedule per round + a retry 30 minutes later (the retry finds nothing to do when the first run took everything).
  // The script works out which round it is from the Thai clock; only the 12:00 round runs the upload step.
  {
    name: 'pms_export_round',
    summary: '[Exporter] HotelTime (04.00–23.00) Extraction rounds',
    schedules: roundSchedules('HotelTime', HOTELTIME_ROUND_HOURS),
  },
];

/**
 * SARA extraction rounds (exporter-sara): registered only when {@link SARA_SCHEDULED} — until then setup creates neither the script nor a schedule. Not "registered but disabled": setup would then switch off
 * a schedule that a person enabled in the UI. No upload.
 */
export const SARA_JOBS = [
  {
    name: 'sara_export_round',
    summary: '[Exporter] SARA (04.00–23.00) Extraction rounds',
    timeout: SARA_TIMEOUT_S,
    tag: SARA_TAG,
    schedules: roundSchedules('SARA', SARA_ROUND_HOURS),
  },
];

/**
 * Data pipeline (hoteltime-schema): registered only when the pipeline bundle is installed. One script, several schedules; the first schedule keeps the script's own path.
 * Legacy: 19:00 (after the 18:00 re-take), 12:45, and the slot ones 06:20 / 23:20. Rounds: 20 and 50 minutes after each enabled round — the second covers the :30 retry (the pipeline has nothing new to ingest from a round that is off).
 * Windmill's cron parser counts days of the week 1-7 with Sunday = 1, so a classic `0` is rejected — use names (SUN).
 */
export const PIPELINE_JOBS = [
  {
    name: 'ht_pipeline_daily',
    summary: '[Pipeline] HotelTime (every round + 20 min) Bronze→Silver→Gold→D1',
    timeout: PIPELINE_TIMEOUT_S,
    schedules: [
      { cron: '0 0 19 * * *', retired: true, summary: '[Pipeline] HotelTime (19.00) Bronze→Silver→Gold→D1' },
      { suffix: '1245', cron: '0 45 12 * * *', retired: true, summary: '[Pipeline] HotelTime (12.45) Bronze→Silver→Gold→D1' },
      { suffix: '0620', cron: '0 20 6 * * *', retired: true, summary: '[Pipeline] HotelTime (06.20) Bronze→Silver→Gold→D1, after the 06.00 round' },
      { suffix: '2320', cron: '0 20 23 * * *', retired: true, summary: '[Pipeline] HotelTime (23.20) Bronze→Silver→Gold→D1, after the 23.00 round' },
      // +20 minutes after each round, and again at +50 (after the :30 retry): a round whose first run failed and whose retry succeeded would otherwise wait for the next round's pipeline
      ...HOTELTIME_ROUND_HOURS.flatMap((hh) => [
        { suffix: `r${hh}`, cron: cronAt(hh, 20), summary: `[Pipeline] HotelTime (${hh}.20) Bronze→Silver→Gold→D1, after the ${hh}.00 round` },
        { suffix: `r${hh}b`, cron: cronAt(hh, 50), summary: `[Pipeline] HotelTime (${hh}.50) Bronze→Silver→Gold→D1, after the ${hh}.30 retry` },
      ]),
    ],
  },
  { name: 'ht_pipeline_weekly_verify', summary: '[Pipeline] HotelTime (Sun 00.30) Weekly full check of Silver', timeout: PIPELINE_TIMEOUT_S, schedules: [{ cron: '0 30 0 * * SUN' }] },
];

/** FoodStory data pipeline (repo foodstory-schema): registered only when its bundle is installed (fs-pipeline/.env exists). 20 and 50 minutes after each FoodStory round. No weekly check. */
export const FS_PIPELINE_JOBS = [
  {
    name: 'fs_pipeline_daily',
    summary: '[Pipeline] FoodStory (every round + 20 min) Bronze→Silver→Gold→D1',
    timeout: PIPELINE_TIMEOUT_S,
    tag: FOODSTORY_TAG,
    // +20 minutes after each FoodStory round, and again at +50 (after the :30 retry) — the same shape as the HotelTime pipeline · the first schedule keeps the script's own path
    // (it used to be 12:45/15:45/18:45 after the old daily runs, which no longer exist) · it runs on the FoodStory worker, so it never overlaps a FoodStory round (and a run that meets another run's lock leaves a `.rerun` flag and exits 0 — the schema side repeats the run once)
    schedules: FOODSTORY_ROUND_HOURS.flatMap((hh, i) => [
      { ...(i === 0 ? {} : { suffix: `r${hh}` }), cron: cronAt(hh, 20), summary: `[Pipeline] FoodStory (${hh}.20) Bronze→Silver→Gold→D1, after the ${hh}.00 round` },
      { suffix: `r${hh}b`, cron: cronAt(hh, 50), summary: `[Pipeline] FoodStory (${hh}.50) Bronze→Silver→Gold→D1, after the ${hh}.30 retry` },
    ]),
  },
];

/**
 * SARA data pipeline (repo sara-schema): registered only when its bundle is installed (sara-pipeline/.env exists) AND SARA's rounds are on — switching SARA off switches these schedules off too.
 * 20 and 50 minutes after each SARA round, on the SARA worker, so it never reads a run folder that an export is still writing. No weekly check.
 */
export const SARA_PIPELINE_JOBS = [
  {
    name: 'sara_pipeline_daily',
    summary: '[Pipeline] SARA (every round + 20 min) Bronze→Silver→Gold→D1',
    timeout: PIPELINE_TIMEOUT_S,
    tag: SARA_TAG,
    schedules: SARA_ROUND_HOURS.flatMap((hh, i) => [
      { ...(i === 0 ? {} : { suffix: `r${hh}` }), cron: cronAt(hh, 20), summary: `[Pipeline] SARA (${hh}.20) Bronze→Silver→Gold→D1, after the ${hh}.00 round` },
      { suffix: `r${hh}b`, cron: cronAt(hh, 50), summary: `[Pipeline] SARA (${hh}.50) Bronze→Silver→Gold→D1, after the ${hh}.30 retry` },
    ]),
  },
];

/**
 * Every schedule Windmill should have, with whether it must be enabled · `create: false` = do not create it when it does not exist yet (a schedule that is off and was never registered)
 * No `.env` switch: the round hours come from rounds.json and a person pauses a schedule in the Windmill UI · `pipelineInstalled` / `fsPipelineInstalled` / `saraPipelineInstalled` = the HotelTime / FoodStory / SARA pipeline bundle exists on this machine
 * · SARA switched off = its schedules (export and pipeline) are listed like retired ones: a copy left from when it was on is switched off, nothing is created
 */
export function desiredSchedules(options) {
  const deployed = wantedJobs(options);
  const switchedOff = (options.saraScheduled ?? SARA_SCHEDULED) ? [] : [...SARA_JOBS, ...SARA_PIPELINE_JOBS];
  return [...deployed, ...switchedOff].flatMap((job) =>
    job.schedules.map((s) => {
      // retired, or a job that is switched off = switched off when it already exists, never created · everything else is on (no .env switch — pause in the Windmill UI)
      const enabled = s.retired !== true && !switchedOff.includes(job);
      return { job, suffix: s.suffix, cron: s.cron, summary: s.summary ?? job.summary, enabled, create: enabled };
    }));
}

/** Jobs to deploy, in order — setup.mjs deploys exactly these, so the scripts and the schedules cannot disagree */
export const wantedJobs = ({ pipelineInstalled, fsPipelineInstalled = false, saraPipelineInstalled = false, saraScheduled = SARA_SCHEDULED }) => [
  ...JOBS,
  ...(saraScheduled ? SARA_JOBS : []),
  ...(pipelineInstalled ? PIPELINE_JOBS : []),
  ...(fsPipelineInstalled ? FS_PIPELINE_JOBS : []),
  ...(saraScheduled && saraPipelineInstalled ? SARA_PIPELINE_JOBS : []),
];
