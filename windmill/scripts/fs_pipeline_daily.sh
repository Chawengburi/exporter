#!/bin/bash
set -euo pipefail
# FoodStory data pipeline (repo foodstory-schema), 20 and 50 minutes after each FoodStory extraction round (see windmill/plan.mjs):
# Bronze (xlsx) -> Silver -> checks -> Gold (local) -> D1 (fs_gold_* only). Same shape as ht_pipeline_daily.sh.
#
# Paths inside the "custom" worker container (mounted in docker-compose.yml):
#   /workspace/fs-pipeline        = pipeline code (read-only) + the real .env (chmod 600): FS_D1_DATABASE, CLOUDFLARE_API_TOKEN, DISCORD_WEBHOOK_URL
#   /workspace/fs-pipeline-state  = silver.sqlite + last-run.json (read-write, on the host)
#   /workspace/exporter/data/foodstory = Bronze (the pipeline only reads it)
# Windmill does not pass the container's env to jobs, so the values are read from the .env file here.
PIPE=/workspace/fs-pipeline
STATE=/workspace/fs-pipeline-state
mkdir -p "$STATE"
# The job runs as root: on every exit, give the state files back to the owner of the pipeline folder (the installer). No effect on Mac, hence `|| true`.
trap 'chown -R --reference="$PIPE" "$STATE" 2>/dev/null || true' EXIT
[ -f "$PIPE/.env" ] || { echo "$PIPE/.env not found: install the FoodStory pipeline bundle and fill in .env first" >&2; exit 2; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || { echo "python3 >= 3.10 is required in the worker" >&2; exit 2; }
set -a; . "$PIPE/.env"; set +a
# install.py creates .env from .env.example with FS_D1_DATABASE empty: without this the run would be local only and the job green while nothing reaches D1
[ -n "${FS_D1_DATABASE:-}" ] || { echo "FS_D1_DATABASE is empty in $PIPE/.env: fill it in (chaweng-db)" >&2; exit 2; }
cd "$PIPE"

# the output is kept (and still streamed to the Windmill log) so a run that only found the lock taken can be told apart from a real run
OUT="$(mktemp)"
trap 'rm -f "$OUT"; chown -R --reference="$PIPE" "$STATE" 2>/dev/null || true' EXIT
set +e
python3 -I pipeline/run_daily.py \
  --bronze /workspace/exporter/data/foodstory \
  --silver "$STATE/silver.sqlite" \
  --database "$FS_D1_DATABASE" \
  --env "$PIPE/.env" --notify 2>&1 | tee "$OUT"
rc=${PIPESTATUS[0]}
set -e

# run_daily.py has no --json: record when the last run ended and how, for whoever looks at the server.
# A run that found another run holding the lock did nothing (it leaves a `.rerun` flag and exits 0: the run that holds the lock repeats once) — it must not stamp "finished"
# over the time of the last real run
if grep -qi 'another run is going' "$OUT"; then
  echo "another pipeline run holds the lock: this run only left the .rerun flag — last-run.json is not updated"
else
  printf '{"finished": "%s", "exit": %d}\n' "$(date -Iseconds)" "$rc" >"$STATE/last-run.json.tmp" && mv "$STATE/last-run.json.tmp" "$STATE/last-run.json"
fi

# run_daily exit codes: 0 pass (also: the lock was taken, the .rerun flag was left) | 1 pass with warnings (cross-checks; already sent to Discord) | 2 a step failed.
# 0/1 = job succeeds, 2 = job fails.
if [ "$rc" -le 1 ]; then exit 0; fi
exit "$rc"
