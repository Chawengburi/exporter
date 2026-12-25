#!/bin/bash
set -euo pipefail
# SARA data pipeline (repo sara-schema), 20 and 50 minutes after each SARA extraction round (see windmill/plan.mjs):
# Bronze (csv + xlsx) -> Silver -> Gold (local) -> cross-checks -> D1 (sara_gold_* only). Same shape as fs_pipeline_daily.sh.
#
# Paths inside the "custom_sara" worker container (mounted in docker-compose.yml):
#   /workspace/sara-pipeline        = pipeline code (read-only) + the real .env (chmod 600): SARA_D1_DATABASE, CLOUDFLARE_API_TOKEN, DISCORD_WEBHOOK_URL
#   /workspace/sara-pipeline-state  = silver.sqlite + last-run.json (read-write, on the host)
#   /workspace/exporter/data/sara   = Bronze (the pipeline only reads it)
# Windmill does not pass the container's env to jobs, so the values are read from the .env file here.
PIPE=/workspace/sara-pipeline
STATE=/workspace/sara-pipeline-state
mkdir -p "$STATE"
# The job runs as root: on every exit, give the state files back to the owner of the pipeline folder (the installer). No effect on Mac, hence `|| true`.
trap 'chown -R --reference="$PIPE" "$STATE" 2>/dev/null || true' EXIT
[ -f "$PIPE/.env" ] || { echo "$PIPE/.env not found: install the SARA pipeline bundle and fill in .env first" >&2; exit 2; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || { echo "python3 >= 3.10 is required in the worker" >&2; exit 2; }
set -a; . "$PIPE/.env"; set +a
# The bundle leaves SARA_D1_DATABASE empty until the system owner approves the data on production: without this the run would be local only and the job green while nothing reaches D1
[ -n "${SARA_D1_DATABASE:-}" ] || { echo "SARA_D1_DATABASE is empty in $PIPE/.env: fill it in (chaweng-db) once the system owner has approved it (AGENT.md)" >&2; exit 2; }
cd "$PIPE"

# the output is kept (and still streamed to the Windmill log) so a run that only found the lock taken can be told apart from a real run
OUT="$(mktemp)"
trap 'rm -f "$OUT"; chown -R --reference="$PIPE" "$STATE" 2>/dev/null || true' EXIT
set +e
python3 -I pipeline/run_daily.py \
  --bronze /workspace/exporter/data/sara \
  --silver "$STATE/silver.sqlite" \
  --database "$SARA_D1_DATABASE" \
  --env "$PIPE/.env" --notify 2>&1 | tee "$OUT"
rc=${PIPESTATUS[0]}
set -e
# Python exits 1 on a crash too, which would pass as "ok with warnings" and send nothing
if [ "$rc" -eq 1 ] && grep -q '^Traceback (most recent call last)' "$OUT"; then rc=2; fi

# run_daily.py has no --json: record when the last run ended and how, for whoever looks at the server.
# A run that found another run holding the lock did nothing (it leaves a `.rerun` flag and exits 0: the run that holds the lock repeats once) — it must not stamp "finished"
# over the time of the last real run
if grep -qi 'another run is going' "$OUT"; then
  echo "another pipeline run holds the lock: this run only left the .rerun flag — last-run.json is not updated"
else
  printf '{"finished": "%s", "exit": %d}\n' "$(date -Iseconds)" "$rc" >"$STATE/last-run.json.tmp" && mv "$STATE/last-run.json.tmp" "$STATE/last-run.json"
fi

# run_daily exit codes: 0 pass (also: the lock was taken, the .rerun flag was left) | 1 pass with warnings (already sent to Discord) | 2 a step failed.
# 0/1 = job succeeds, 2 = job fails.
if [ "$rc" -le 1 ]; then exit 0; fi
exit "$rc"
