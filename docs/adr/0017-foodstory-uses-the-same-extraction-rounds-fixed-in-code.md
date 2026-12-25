# FoodStory uses the same extraction rounds as HotelTime, and both Sites' round times are fixed in code (amends ADR-0014 and the 12/15/18 schedule of exporter-foodstory-scheduled-daily)

---
status: proposed
---

2026-12-17 · decided by the owner in `/grill-with-docs`; **proposed** until the owner has read this text and the open items at the end are settled. Code is not changed yet.

**Context.** HotelTime runs five extraction rounds a day (ADR-0014) while FoodStory still runs at 12:00 with catch-up at 15:00/18:00 and never takes the current day: its data reaches D1 up to a day late.
Two sets of times for two Sites is a source of confusion. The owner's goal is data that is **as fresh and as stable as possible, improved step by step** — not a fixed latency number and not tied to today's
opening hours (new services may bring data outside them, and something that reads D1 in real time must not see a Site that lags for no reason).

**Decision.**
- **One time table for both Sites:** 04, 08, 12, 16, 20, 23 (Asia/Bangkok). **Update 2026-12-18 (owner): 04 is on as a trial for FoodStory too** (it was first held back until the HotelTime night-audit question, 4h-rounds ticket 11, is answered; the owner chose to open it on both Sites while that stays open).
  **Update 2026-12-17 (owner):** HotelTime's 04:00 round is switched **on as a trial** straight away (`HOTELTIME_ROUNDS` now has all six; to switch it off, disable its Windmill schedules) and watched through `exporter status`. FoodStory follows when it joins the rounds.
- **FoodStory gets the same round rules as HotelTime:** every round takes all snapshot reports and the per-day reports of today (an incomplete version), catches up missing days (cap 3), and re-fetches yesterday at 08 and 12 (12 = the confirming version).
  One login per round (the FoodStory `--daily` path already does this). The upload leg runs in the 12:00 round only and sends what HotelTime sends (yesterday's per-day files, the 23:00 snapshot) — the uploader has very low priority, nothing else changes there.
  FoodStory's data day is assumed to end at midnight: in 15 days (Dec 2026) the first bill was 06:00–10:00 and the last 15:33–19:03 in `salebybill` — checked for that one report only.
- **No environment switch for rounds, for either Site.** The times live in code (one module read by both Sites). `HOTELTIME_ROUNDS` and `HOTELTIME_SNAPSHOT_SLOTS` are removed (done 2026-12-17: code, setup, tests, docs); there is no `FOODSTORY_ROUNDS`.
  The legacy Windmill schedules (`pms_export_daily`, `pms_export_daily_catchup`, `pms_export_snapshot_0600/2300`, `foodstory_export_daily`, `foodstory_export_daily_catchup`) and the `--snapshot-slot` command are removed (done 2026-12-17). The legacy schedules stay in `windmill/plan.mjs` as `retired` entries only so `setup.mjs` can switch off a copy that already exists on a machine; their script files are no-op stubs.
  The manual commands (`--daily`, `--date`, `--baseline`, `--from/--to`) stay: they are used by hand in real incidents. Pausing is done by disabling the schedule in the Windmill UI, not in `.env`; `setup.mjs` leaves a schedule that a person switched off as it is (it lists them; `--enable-all` turns everything back on) so a pause survives an update.
  `exporter/.env` keeps only what is really per-machine: credentials, URLs, webhooks, the 2captcha key, the go-live date.
- **`dayComplete` flag in `_manifest.json`** (both Sites): `false` on a per-day file taken before its data day ended, `true` once a version taken after the day's cut exists. Consumers use it to tell "not settled yet" from "wrong"
  (see "incomplete version" in `CONTEXT.md`). It is the contract with `foodstory-schema` and `hoteltime-schema`: their cross-checks must not block the D1 push because of a day that is still open.
- **FoodStory login failure rules:** a failure caused by captcha, account or the 429 limit is not retried inside the same round (the next round is the retry); a network failure (`dns` etc.) is retried once at :30.
  A daily login cap and its value are **not decided here** — 12 was proposed for 5–6 rounds, and it does not fit a more frequent schedule.
- **FoodStory timeout** of the Windmill job: 1200 seconds (was 3600; measured runs take 3–5 minutes, the slowest seen 12.3). Done in `windmill/plan.mjs` on 2026-12-17; takes effect when `setup.mjs` is run on Ubuntu.

**Why not the alternatives.**
1. *A separate switch for FoodStory (`FOODSTORY_ROUNDS`).* More states to explain; the owner wants the two Sites to be the same. Rolling back is a code revert plus a Windmill schedule toggle.
2. *Keep `HOTELTIME_ROUNDS` as a kill switch.* Rounds have run on Ubuntu since 2026-11-17; the `off` mode keeps the whole legacy path alive in the code, the status rules and the glossary for a state nobody uses.
3. *Rounds only during the hours when FoodStory sells (07–19).* Rejected: it ties the schedule to today's opening hours. Rounds at 20 and 23 cost one 2captcha solve each and probably add no sales — accepted for simplicity and for future services.
4. *Make the round hours configurable now (for 1–2 hour gaps).* Not now. `ROUND_HOURS`, the 23:00 window (a round must not cross midnight) and the `@round-HH` ids are tied to hours; a design without measured limits (session lifetime, several sessions per account, FoodStory's 429 threshold) would be a guess.

**Consequences.**
- ADR-0014's text is partly out of date: it says the exporter logs in once **per report** (~310 logins a day) and rejects hourly rounds for "~1 600 logins a day". Since ticket 12 (`core/shared-session.ts`, `pms_export_round.sh`) HotelTime logs in once per round,
  so hourly would be 24 logins a day per Site. The remaining reasons to wait are the 007 index in `hoteltime-schema` and the FoodStory login limit. The 04:00 round of ADR-0014 is not dropped, only parked.
- FoodStory: 6 logins (2captcha solves) a day instead of 1–3. FoodStory shows 429 after ~10 logins in a short time (measured 2026-11-25); 6 rounds spaced 4 hours apart are far from that (the :30 retry adds a login only after a network failure).
- Status and Discord for FoodStory use the HotelTime round rules (summary from rounds 12 and 23); the 15:00/18:30 deadlines of the legacy mode go away for both Sites.
- Gold in both schema repos must take the **latest file per data day** (HotelTime already does; FoodStory re-ingests the day folder by its manifest, so it sees the newest file). The cross-check block on the push is the real risk: see the contract note in `.scratch/exporter-foodstory-rounds/schema-contract.md`.
- Freshness is no longer a number but a direction; each step (more rounds, session reuse, a pipeline that follows a round at once) is its own decision.

**Open items (not decided; do not assume).**
- Cadence: how soon, and whether 1–2 hours needs session reuse across rounds (FoodStory session lifetime and parallel sessions are unmeasured — ADR-0010 left this open).
- ~~Parallelism~~ **Decided 2026-12-17 (owner): a second Chromium worker, one per Site.** HotelTime jobs run on tag `chromium`, FoodStory jobs on `chromium-foodstory`; one job at a time per Site (one worker per tag), so a Site's run never overlaps itself and its pipeline lock is not hit. Ubuntu has ~24 GB free; each worker is limited to 2 GB. Done in `windmill/docker-compose.yml`, `plan.mjs`, `setup.mjs` (ticket 01 of exporter-foodstory-rounds). Not yet deployed on Ubuntu.
- Pipeline after a round: both pipelines hold an `flock` (`<silver>.lock`). **Settled 2026-12-18 (schema side, not yet merged):** a run that finds the lock taken writes `<silver>.rerun` and exits 0; the run that holds the lock repeats once when it ends — no exit 3 any more. `fs_pipeline_daily.sh` therefore does not stamp `last-run.json` for such a run (it looks for `another run is going` in the output). The pipelines run at +20 and +50 minutes after every round (plan.mjs), so a second run is normal.
- 04:00 runs as a HotelTime trial from 2026-12-17; whether it stays, and whether FoodStory gets it, waits for a measured answer in ticket 11.

**Update 2026-12-17:** the round hours of both Sites are written in one file, `exporter/src/core/rounds.json`. `run-planner.ts` (`HOTELTIME_ROUNDS`, `FOODSTORY_ROUNDS`; `HOTELTIME_ROUNDS` was called `DEFAULT_ROUNDS`), `windmill/plan.mjs` and the Windmill round scripts (placeholders `@HOTELTIME_ROUND_HOURS@` / `@FOODSTORY_ROUND_HOURS@`, filled by `setup.mjs`) all read it. A typo fails at load (an hour without a `ROUND_WINDOW` entry). Both Sites enter `export --round` through one function, `admitRound`.

**Update 2026-12-23 (SARA):** a third Site, SARA, uses the same round hours with a third Chromium worker (tag `chromium-sara`). Unlike the other two it has one switch in code, `saraScheduledFrom` in `rounds.json`, because it is prepared before the owner puts it into service: `null` = setup registers nothing, a date = on. There is still no `.env` switch, and a round is still paused in the Windmill UI. Its summary tables are taken in round 23 only; every other SARA report follows every round. No upload (ADR-0015) and no pipeline. *(2026-12-25: SARA now has one, `sara_pipeline_daily` at :20 and :50 after each round, registered once its bundle is installed; repo sara-schema.)*
