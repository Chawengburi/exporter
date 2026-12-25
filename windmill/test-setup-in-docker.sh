#!/bin/bash
# Tests windmill/setup.mjs against a fully separate test Windmill (ticket 03 of exporter-ubuntu-deploy — seam agreed with the owner 2026-10-12)
#
#   bash windmill/test-setup-in-docker.sh
#
# Does not touch the Windmill that is running HotelTime: copies windmill/ to a temporary folder (with a fake exporter/ next to it — no real code is mounted into any container)
# · compose project `wmtest` · port 18000 · starts only db + windmill_server + caddy (setup goes through the API, so no worker is needed and no real report is run)
# · the whole stack is always removed (down -v) even on failure · a real pass must show "ALL PASSED"
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT=18000
BASE="http://127.0.0.1:$PORT"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/wmtest.XXXXXX")"
WM="$WORK/windmill"
compose() { (cd "$WM" && docker compose -p wmtest "$@"); }
cleanup() { compose down -v >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
fail() { echo "✘ FAIL: $*"; exit 1; }
pass() { echo "✔ $*"; }

mkdir -p "$WM" "$WORK/exporter/data" "$WORK/exporter/recon/captures"
cp -R "$SRC/." "$WM/"
mkdir -p "$WORK/exporter/src/core" && cp "$SRC/../exporter/src/core/rounds.json" "$WORK/exporter/src/core/"  # plan.mjs reads the round hours from here (relative to windmill/)
# the parts below start from SARA off, whatever the repo's switch says today (the SARA section turns it on itself)
node -e 'const fs = require("fs"); const f = process.argv[1]; const j = JSON.parse(fs.readFileSync(f)); j.saraScheduledFrom = null; fs.writeFileSync(f, JSON.stringify(j))' "$WORK/exporter/src/core/rounds.json"
rm -f "$WM/.env"
: >"$WM/.admin-password" # an empty file (e.g. someone created it but has not put the password in yet) must count as no password, not fail with an error
PG="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
sed -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$PG|" -e "s|^DATABASE_URL=postgres://postgres:[^@]*@|DATABASE_URL=postgres://postgres:$PG@|" \
  "$SRC/.env.example" >"$WM/.env"
echo "WM_PORT=$PORT" >>"$WM/.env"
# since ADR-0017 the rounds are fixed in the code: no setting of exporter/.env changes which schedules exist
: >"$WORK/exporter/.env"

echo "== Starting the test Windmill (project wmtest, port $PORT)"
compose up -d db windmill_server caddy >/dev/null 2>&1 || { compose logs --tail 30; fail "could not start the test stack"; }

api() { # api <METHOD> <path> [json] — uses $TOKEN
  curl -sS -X "$1" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' ${3:+--data "$3"} "$BASE/api$2"
}
login() { curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
  --data "{\"email\":\"admin@windmill.dev\",\"password\":\"$1\"}" "$BASE/api/auth/login"; }

echo "== First run"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/first.out" || fail "first setup run exit $?"
# GNU stat first — on Linux `stat -f` is the filesystem status, which prints several lines and then the fallback value, so comparing it with 600 can never match
perm() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
[ -s "$WM/.admin-password" ] && [ "$(perm "$WM/.admin-password")" = 600 ] \
  && pass ".admin-password created with permissions 600" || fail "no .admin-password or its permissions are not 600"
NEWPW="$(cat "$WM/.admin-password")"
[ "${#NEWPW}" -ge 24 ] && pass "the new admin password is long enough" || fail "the admin password is too short"
CODE="$(login changeme)"
[ "$CODE" != 200 ] && [ "$CODE" != 000 ] && pass "the default password changeme no longer works (HTTP $CODE)" || fail "changeme still works, or the server did not answer (HTTP $CODE)"
[ "$(login "$NEWPW")" = 200 ] && pass "login with the new password works" || fail "login with the new password failed"
TOKEN="$(curl -sS -H 'content-type: application/json' --data "{\"email\":\"admin@windmill.dev\",\"password\":\"$NEWPW\"}" "$BASE/api/auth/login")"
WHO="$(api GET /w/admins/users/whoami | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).username)')"

api GET /configs/get/worker__custom | node -e '
  const c = JSON.parse(require("fs").readFileSync(0)); if (JSON.stringify(c?.worker_tags) !== JSON.stringify(["chromium"])) process.exit(1)
' && pass "worker group custom listens on the tag chromium" || fail "the worker__custom config is wrong"
api GET /configs/get/worker__custom_fs | node -e '
  const c = JSON.parse(require("fs").readFileSync(0)); if (JSON.stringify(c?.worker_tags) !== JSON.stringify(["chromium-foodstory"])) process.exit(1)
' && pass "worker group custom_fs listens on the tag chromium-foodstory (FoodStory has its own worker)" || fail "the worker__custom_fs config is wrong"

for name in pms_export_daily pms_export_daily_catchup foodstory_export_daily foodstory_export_daily_catchup foodstory_export_round pms_export_snapshot_0600 pms_export_snapshot_2300; do
  api GET "/w/admins/scripts/get/p/u/$WHO/$name" >"$WORK/$name.json"
  node --input-type=module -e '
    import fs from "node:fs";
    const [file, json, tag, plan] = process.argv.slice(1);
    const { renderScript } = await import(plan);
    const s = JSON.parse(fs.readFileSync(json)); const want = renderScript(fs.readFileSync(file, "utf8"));
    if (s.content !== want || s.language !== "bash" || s.tag !== tag) process.exit(1);
  ' "$SRC/scripts/$name.sh" "$WORK/$name.json" "$([[ $name == foodstory_* ]] && echo chromium-foodstory || echo chromium)" "$SRC/plan.mjs" && pass "script u/$WHO/$name: content matches the file in the repo, bash, the tag of its Site" || fail "script $name is wrong"
done
# exporter-foodstory-scheduled-daily ticket 04: the FoodStory job's time cap is set on the script itself (not relying on Windmill's default) — Windmill must really store it
for name in foodstory_export_daily foodstory_export_daily_catchup foodstory_export_round; do
  node -e 'if (JSON.parse(require("fs").readFileSync(process.argv[1])).timeout !== 1200) process.exit(1)' "$WORK/$name.json" \
    && pass "script $name has a 1200-second time cap" || fail "script $name has no time cap (does Windmill not store the timeout?)"
done

schedule_exists() { api GET "/w/admins/schedules/exists/u/$WHO/$1" | grep -qx true; }
check_schedule() { # <path> <cron> <script_path>
  api GET "/w/admins/schedules/get/$1" | node -e '
    const [cron, script, who] = process.argv.slice(1);
    const s = JSON.parse(require("fs").readFileSync(0));
    const ok = s.schedule === cron && s.timezone === "Asia/Bangkok" && s.script_path === script && s.enabled === true
      && !s.is_flow && s.permissioned_as === `u/${who}`;
    if (!ok) { console.error(JSON.stringify(s)); process.exit(1); }
  ' "$2" "$3" "$WHO"
}
# ADR-0017: every old schedule is retired — never created; the rounds (HotelTime 04..23, FoodStory 08..23, each + a :30 retry) are on from the start
! schedule_exists pms_export_daily && ! schedule_exists pms_export_daily_catchup && ! schedule_exists pms_export_snapshot_0600 && ! schedule_exists pms_export_snapshot_2300 \
  && pass "HotelTime: the old noon / catch-up / snapshot-slot schedules are not created (retired)" || fail "a retired HotelTime schedule was created"
check_schedule "u/$WHO/pms_export_round" "0 0 4 * * *" "u/$WHO/pms_export_round" \
  && check_schedule "u/$WHO/pms_export_round_r12" "0 0 12 * * *" "u/$WHO/pms_export_round" \
  && check_schedule "u/$WHO/pms_export_round_r23retry" "0 30 23 * * *" "u/$WHO/pms_export_round" \
  && pass "HotelTime: round schedules are enabled (04.00 keeps the script path, 12.00, 23.30 retry), permissioned_as the user who set it up" || fail "the HotelTime round schedules are wrong"
# ADR-0017: FoodStory's old schedules are retired — never created; the rounds (04/08/12/16/20/23 + :30 retry) are on from the start, on the FoodStory worker
! schedule_exists foodstory_export_daily && ! schedule_exists foodstory_export_daily_catchup \
  && pass "FoodStory: the old noon and catch-up schedules are not created (retired)" || fail "a retired FoodStory schedule was created"
check_schedule "u/$WHO/foodstory_export_round" "0 0 4 * * *" "u/$WHO/foodstory_export_round" \
  && check_schedule "u/$WHO/foodstory_export_round_r12" "0 0 12 * * *" "u/$WHO/foodstory_export_round" \
  && check_schedule "u/$WHO/foodstory_export_round_r23retry" "0 30 23 * * *" "u/$WHO/foodstory_export_round" \
  && pass "FoodStory: round schedules are enabled (08.00 keeps the script path, 12.00, 23.30 retry)" || fail "FoodStory: the round schedules are wrong"
! schedule_exists foodstory_export_round_r04 && pass "FoodStory: no 04:00 round" || fail "FoodStory has a 04:00 round"
api GET "/w/admins/scripts/get/p/u/$WHO/pms_export_round" >"$WORK/pms_export_round.json"
HASH1="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).hash)' "$WORK/pms_export_round.json")"

echo "== Re-run: nothing may change"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/second.out" || fail "second setup run exit $?"
[ "$(cat "$WM/.admin-password")" = "$NEWPW" ] && pass "the admin password is unchanged" || fail "the re-run changed the admin password"
HASH2="$(api GET /w/admins/scripts/get/p/u/$WHO/pms_export_round | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).hash)')"
[ "$HASH1" = "$HASH2" ] && pass "no new script version is created" || fail "the re-run created a new script version"
grep -q "Changed [0-9]" "$WORK/second.out" && ! grep -q "Nothing changed" "$WORK/second.out" && fail "the re-run reports that something changed" || true
grep -q "Nothing changed" "$WORK/second.out" && pass "reports that nothing changed" || fail "the re-run does not say that nothing changed"

echo "== Edit a script in the repo and run again: it must get a new version (update the machine with git pull + re-run)"
printf '\n# changed\n' >>"$WM/scripts/pms_export_round.sh"
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "third setup run exit $?"
api GET /w/admins/scripts/get/p/u/$WHO/pms_export_round | node -e '
  const s = JSON.parse(require("fs").readFileSync(0)); if (!s.content.endsWith("# changed\n")) process.exit(1)
' && pass "the script edited in the repo is deployed as a new version" || fail "no new version was deployed"

echo "== A schedule a person switched off stays off after an update (ADR-0017) and is listed, --enable-all turns it back on · the tag the administrator added to the worker is kept"
api POST "/w/admins/schedules/setenabled/u/$WHO/pms_export_round_r12" '{"enabled":false}' >/dev/null
api POST /configs/update/worker__custom '{"worker_tags":["chromium","extra-tag"]}' >/dev/null
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/leftoff.out" >/dev/null || fail "setup run with a paused schedule exit $?"
api GET "/w/admins/schedules/get/u/$WHO/pms_export_round_r12" | node -e 'if (JSON.parse(require("fs").readFileSync(0)).enabled !== false) process.exit(1)' \
  && pass "the schedule that a person switched off was left off" || fail "setup switched a paused schedule back on"
grep -q "Left switched off as found (1): u/$WHO/pms_export_round_r12" "$WORK/leftoff.out" && grep -q "enable-all" "$WORK/leftoff.out" \
  && pass "setup lists the schedule it left off and says how to turn it on" || fail "the paused schedule was not listed"
api GET /configs/get/worker__custom | node -e '
  const t = JSON.parse(require("fs").readFileSync(0)).worker_tags; if (!(t.includes("chromium") && t.includes("extra-tag"))) process.exit(1)
' && pass "the tag the administrator added is still there" || fail "the added tag is gone"
node "$WM/setup.mjs" --base "$BASE" --enable-all >/dev/null || fail "setup --enable-all exit $?"
api GET "/w/admins/schedules/get/u/$WHO/pms_export_round_r12" | node -e 'if (JSON.parse(require("fs").readFileSync(0)).enabled !== true) process.exit(1)' \
  && pass "--enable-all switched the paused schedule back on" || fail "--enable-all did not switch it on"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/after-enable.out" >/dev/null; ! grep -q "Left switched off" "$WORK/after-enable.out" && pass "nothing is listed as left off afterwards" || fail "still listed as left off"

echo "== Retired schedules that already exist on a machine (created by an older setup) are switched off, not deleted, and not re-created"
api POST /w/admins/schedules/create "{\"path\":\"u/$WHO/pms_export_daily\",\"schedule\":\"0 0 12 * * *\",\"timezone\":\"Asia/Bangkok\",\"script_path\":\"u/$WHO/pms_export_daily\",\"is_flow\":false,\"args\":{},\"enabled\":true,\"summary\":\"[Exporter] HotelTime (12.00) Daily\"}" >/dev/null
api POST /w/admins/schedules/create "{\"path\":\"u/$WHO/foodstory_export_daily\",\"schedule\":\"0 0 12 * * *\",\"timezone\":\"Asia/Bangkok\",\"script_path\":\"u/$WHO/foodstory_export_daily\",\"is_flow\":false,\"args\":{},\"enabled\":true,\"summary\":\"[Exporter] FoodStory (12.00) Daily\"}" >/dev/null
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "setup run with legacy schedules present exit $?"
sched_enabled() { api GET "/w/admins/schedules/get/u/$WHO/$1" | node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0)).enabled))'; }
[ "$(sched_enabled pms_export_daily)" = false ] && [ "$(sched_enabled foodstory_export_daily)" = false ] \
  && pass "an existing legacy schedule is switched off by setup (HotelTime and FoodStory)" || fail "an existing legacy schedule is still enabled"
! schedule_exists pms_export_daily_catchup && ! schedule_exists pms_export_snapshot_2300 && pass "legacy schedules that were absent stay absent" || fail "setup re-created a retired schedule"

echo "== Data pipeline jobs: registered only when pipeline/.env exists (this check once let an invalid weekly cron through) · one script, several schedules"
[ ! -e "$WORK/pipeline/.env" ] || fail "the fixture unexpectedly has a pipeline/.env already"
! schedule_exists ht_pipeline_daily && pass "no pipeline job exists while pipeline/.env is missing" || fail "pipeline jobs exist without pipeline/.env"
mkdir -p "$WORK/pipeline" && echo "HT_D1_DATABASE=dummy" >"$WORK/pipeline/.env"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/pipeline.out" || fail "setup run with pipeline/.env exit $?"
check_pipeline_schedule() { # <schedule name> <cron>  (always the script ht_pipeline_daily unless the name starts with ht_pipeline_weekly)
  local script="${1%%_r[0-9][0-9]}"; script="${script%%_r[0-9][0-9]b}" # `_r12` / `_r12b` suffixes
  check_schedule "u/$WHO/$1" "$2" "u/$WHO/$script"
}
check_pipeline_schedule ht_pipeline_daily_r04 "0 20 4 * * *" \
  && check_pipeline_schedule ht_pipeline_daily_r12 "0 20 12 * * *" \
  && check_pipeline_schedule ht_pipeline_daily_r12b "0 50 12 * * *" \
  && check_pipeline_schedule ht_pipeline_daily_r23b "0 50 23 * * *" \
  && pass "the HotelTime pipeline follows every round by 20 minutes and again at +50 (the :30 retry)" || fail "a HotelTime pipeline schedule is wrong or missing"
check_pipeline_schedule ht_pipeline_weekly_verify "0 30 0 * * SUN" \
  && pass "ht_pipeline_weekly_verify: Sunday 00:30 schedule is accepted by Windmill and enabled" || fail "the ht_pipeline_weekly_verify schedule is wrong or missing"
! schedule_exists ht_pipeline_daily_1245 && ! schedule_exists ht_pipeline_daily_2320 && ! schedule_exists ht_pipeline_daily_0620 \
  && pass "the retired pipeline schedules (19:00 / 12:45 / 06:20 / 23:20) are not registered" || fail "a retired pipeline schedule was registered"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/pipeline-second.out" || fail "second setup run with pipeline/.env exit $?"
grep -q "Nothing changed" "$WORK/pipeline-second.out" && pass "the re-run with the pipeline jobs reports that nothing changed" || fail "the re-run with the pipeline jobs is not idempotent"

echo "== FoodStory pipeline job: registered only when fs-pipeline/.env exists · +20/+50 after each round · 1-hour cap · no weekly job"
! schedule_exists fs_pipeline_daily && pass "no FoodStory pipeline job while fs-pipeline/.env is missing" || fail "fs_pipeline_daily exists without fs-pipeline/.env"
mkdir -p "$WORK/fs-pipeline" && echo "FS_D1_DATABASE=dummy" >"$WORK/fs-pipeline/.env"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/fs-pipeline.out" || fail "setup run with fs-pipeline/.env exit $?"
check_schedule "u/$WHO/fs_pipeline_daily" "0 20 4 * * *" "u/$WHO/fs_pipeline_daily" \
  && check_schedule "u/$WHO/fs_pipeline_daily_r23b" "0 50 23 * * *" "u/$WHO/fs_pipeline_daily" \
  && pass "fs_pipeline_daily: 20 and 50 minutes after each FoodStory round (04.20 keeps the script path, 23.50)" || fail "the fs_pipeline_daily schedule is wrong or missing"
api GET "/w/admins/scripts/get/p/u/$WHO/fs_pipeline_daily" >"$WORK/fs_pipeline_daily.json"
node -e '
  const [file, json] = process.argv.slice(1); const fs = require("fs");
  const s = JSON.parse(fs.readFileSync(json));
  if (s.content !== fs.readFileSync(file, "utf8") || s.tag !== "chromium-foodstory" || s.timeout !== 3600) process.exit(1);
' "$SRC/scripts/fs_pipeline_daily.sh" "$WORK/fs_pipeline_daily.json" \
  && pass "script fs_pipeline_daily: content matches the repo, tag chromium-foodstory, 3600-second cap" || fail "script fs_pipeline_daily is wrong"
! schedule_exists fs_pipeline_weekly_verify && pass "no FoodStory weekly job" || fail "a FoodStory weekly job was registered"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/fs-pipeline-second.out" || fail "second setup run with fs-pipeline/.env exit $?"
grep -q "Nothing changed" "$WORK/fs-pipeline-second.out" && pass "the re-run with the FoodStory pipeline job reports that nothing changed" || fail "the re-run with the FoodStory pipeline job is not idempotent"

echo "== SARA: one switch (saraScheduledFrom in rounds.json) · off = no script and no schedule · on = 6 rounds + :30 retries on its own worker · off again = its schedules stop"
sara_switch() { # <null | "YYYY-MM-DD" with quotes>
  node -e 'const fs = require("fs"); const [f, v] = process.argv.slice(1); const j = JSON.parse(fs.readFileSync(f)); j.saraScheduledFrom = JSON.parse(v); fs.writeFileSync(f, JSON.stringify(j))' "$WORK/exporter/src/core/rounds.json" "$1"
}
others() { # every script version and schedule that is not SARA's, to prove that switching SARA on changes nothing else
  { api GET "/w/admins/scripts/list?per_page=100" | node -e 'for (const s of JSON.parse(require("fs").readFileSync(0))) if (!/sara_/.test(s.path)) console.log(s.path, s.hash, s.summary, s.tag)'
    api GET "/w/admins/schedules/list?per_page=100" | node -e 'for (const s of JSON.parse(require("fs").readFileSync(0))) if (!/sara_/.test(s.path)) console.log(s.path, s.schedule, s.enabled, s.summary)'; } | sort
}
sara_schedules() { api GET "/w/admins/schedules/list?per_page=100" | node -e 'const s = JSON.parse(require("fs").readFileSync(0)).filter((x) => /\/sara_/.test(x.path)); process.stdout.write(`${s.length} ${s.filter((x) => x.enabled).length}`)'; }
sara_switch null
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/sara-off.out" >/dev/null || fail "setup run with SARA off exit $?"
[ "$(sara_schedules)" = "0 0" ] && api GET "/w/admins/scripts/exists/p/u/$WHO/sara_export_round" | grep -qx false && grep -q "SARA is switched off" "$WORK/sara-off.out" \
  && pass "SARA off: no script, no schedule, and setup says so" || fail "something of SARA was registered while it is off"
api GET /configs/get/worker__custom_sara | node -e 'if (JSON.stringify(JSON.parse(require("fs").readFileSync(0))?.worker_tags) !== JSON.stringify(["chromium-sara"])) process.exit(1)' \
  && pass "worker group custom_sara listens on the tag chromium-sara only" || fail "the worker__custom_sara config is wrong"
others >"$WORK/others-before"
[ "$(wc -l <"$WORK/others-before")" -gt 20 ] || fail "the list of the other jobs is too short to compare"
sara_switch '"2026-12-28"'
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "setup run with SARA on exit $?"
[ "$(sara_schedules)" = "12 12" ] \
  && check_schedule "u/$WHO/sara_export_round" "0 0 4 * * *" "u/$WHO/sara_export_round" \
  && check_schedule "u/$WHO/sara_export_round_r23" "0 0 23 * * *" "u/$WHO/sara_export_round" \
  && check_schedule "u/$WHO/sara_export_round_r23retry" "0 30 23 * * *" "u/$WHO/sara_export_round" \
  && pass "SARA on: 12 schedules, all enabled" || fail "the SARA schedules are wrong ($(sara_schedules))"
api GET "/w/admins/scripts/get/p/u/$WHO/sara_export_round" | node -e '
  const s = JSON.parse(require("fs").readFileSync(0)); if (s.tag !== "chromium-sara" || s.timeout !== 600 || !s.content.includes("for r in 04 08 12 16 20 23; do")) process.exit(1)
' && pass "script sara_export_round: tag chromium-sara, 600-second cap, round hours filled in" || fail "script sara_export_round is wrong"
others | cmp -s - "$WORK/others-before" && pass "switching SARA on changed no script or schedule of the other Sites" || fail "switching SARA on changed another Site"
api POST "/w/admins/schedules/setenabled/u/$WHO/sara_export_round_r12" '{"enabled":false}' >/dev/null
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/sara-paused.out" >/dev/null || fail "setup run with a paused SARA schedule exit $?"
[ "$(sara_schedules)" = "12 11" ] && grep -q "Left switched off as found (1): u/$WHO/sara_export_round_r12" "$WORK/sara-paused.out" \
  && pass "a SARA schedule that a person switched off stays off" || fail "setup switched a paused SARA schedule back on"
sara_switch null
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "setup run after switching SARA off again exit $?"
[ "$(sara_schedules)" = "12 0" ] && others | cmp -s - "$WORK/others-before" && pass "SARA off again: its schedules are switched off, the other Sites are untouched" || fail "switching SARA off again is wrong ($(sara_schedules))"

echo "== SARA pipeline job: registered only when sara-pipeline/.env exists and SARA is on · +20/+50 after each round · on the SARA worker · switched off with SARA"
sara_switch '"2026-12-28"'
node "$WM/setup.mjs" --base "$BASE" --enable-all >/dev/null || fail "setup run with SARA on, before its pipeline exit $?"
! schedule_exists sara_pipeline_daily && pass "no SARA pipeline job while sara-pipeline/.env is missing" || fail "sara_pipeline_daily exists without sara-pipeline/.env"
mkdir -p "$WORK/sara-pipeline" && echo "SARA_D1_DATABASE=dummy" >"$WORK/sara-pipeline/.env"
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "setup run with sara-pipeline/.env exit $?"
check_schedule "u/$WHO/sara_pipeline_daily" "0 20 4 * * *" "u/$WHO/sara_pipeline_daily" \
  && check_schedule "u/$WHO/sara_pipeline_daily_r23b" "0 50 23 * * *" "u/$WHO/sara_pipeline_daily" \
  && pass "sara_pipeline_daily: 20 and 50 minutes after each SARA round (04.20 keeps the script path, 23.50)" || fail "the sara_pipeline_daily schedule is wrong or missing"
api GET "/w/admins/scripts/get/p/u/$WHO/sara_pipeline_daily" >"$WORK/sara_pipeline_daily.json"
node -e '
  const [file, json] = process.argv.slice(1); const fs = require("fs");
  const s = JSON.parse(fs.readFileSync(json));
  if (s.content !== fs.readFileSync(file, "utf8") || s.tag !== "chromium-sara" || s.timeout !== 3600) process.exit(1);
' "$SRC/scripts/sara_pipeline_daily.sh" "$WORK/sara_pipeline_daily.json" \
  && pass "script sara_pipeline_daily: content matches the repo, tag chromium-sara, 3600-second cap" || fail "script sara_pipeline_daily is wrong"
node "$WM/setup.mjs" --base "$BASE" | tee "$WORK/sara-pipeline-second.out" >/dev/null || fail "second setup run with the SARA pipeline exit $?"
grep -q "Nothing changed" "$WORK/sara-pipeline-second.out" && pass "the re-run with the SARA pipeline job reports that nothing changed" || fail "the re-run with the SARA pipeline job is not idempotent"
sara_switch null
node "$WM/setup.mjs" --base "$BASE" >/dev/null || fail "setup run switching SARA off with its pipeline exit $?"
[ "$(sched_enabled sara_pipeline_daily)" = false ] && [ "$(sched_enabled sara_pipeline_daily_r23b)" = false ] \
  && pass "SARA off: its pipeline schedules are switched off too" || fail "a SARA pipeline schedule is still on with SARA off"

echo "== Names shown in the Windmill UI: every script and schedule is labelled '[Exporter] ...' or '[Pipeline] ...' and the list sorts by tool, system, then time"
api GET "/w/admins/scripts/list?per_page=100" >"$WORK/scripts-list.json"
api GET "/w/admins/schedules/list?per_page=100" >"$WORK/schedules-list.json"
node -e '
  const fs = require("fs");
  const scripts = JSON.parse(fs.readFileSync(process.argv[1])).filter((s) => /^u\//.test(s.path) && !/\/hub_sync$/.test(s.path)); // hub_sync = Windmill'"'"'s own built-in job, not ours
  const schedules = JSON.parse(fs.readFileSync(process.argv[2])).filter((s) => /^u\//.test(s.path) && !/\/hub_sync$/.test(s.path));
  const bad = [];
  for (const x of [...scripts.map((s) => [s.path, s.summary]), ...schedules.map((s) => [s.path, s.summary])]) {
    if (!/^\[(Exporter|Pipeline)\] (HotelTime|FoodStory|SARA) \(.+\) \S/.test(x[1] ?? "")) bad.push(x.join(" => "));
  }
  if (bad.length) { console.error("badly named:", bad); process.exit(1); }
  const names = scripts.map((s) => s.summary);
  if (new Set(names).size !== names.length) { console.error("duplicate script names", names); process.exit(1); }
  const sorted = [...names].sort();
  const first = (n) => n.match(/^\[(\w+)\] (\w+)/).slice(1, 3).join(" ");
  // sorted by name must keep every tool+system together (no interleaving)
  const groups = sorted.map(first); const seen = new Set(); let prev = "";
  for (const g of groups) { if (g !== prev && seen.has(g)) { console.error("a group is split in the sorted list", groups); process.exit(1); } seen.add(g); prev = g; }
' "$WORK/scripts-list.json" "$WORK/schedules-list.json" \
  && pass "every script and schedule has a '[Tool] System (times) what' name, no duplicates, and the sorted list keeps each tool+system together" \
  || fail "the names in the Windmill UI do not follow the convention (or Windmill dropped a schedule summary — see above)"

echo "ALL PASSED"
