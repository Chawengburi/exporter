#!/bin/bash
set -euo pipefail
# SARA extraction round (exporter-sara): every report of the round in ONE login. No upload step: SARA files are never sent to the uploader (staff names).
# Windmill runs this at every round hour (Thai time) and again 30 minutes later as the retry (the retry finds nothing to do, and does not log in, when the first run took everything;
# it also does not log in again when the site refused the login: the next round is the retry).
# The round is worked out from the Thai clock (the latest round hour that has started), so a run that Windmill starts late (queue) still belongs to its own round.
# The one switch of the automatic rounds is `saraScheduledFrom` in exporter/src/core/rounds.json (see plan.mjs). To pause a round, disable its schedule in the Windmill UI.
# the job runs as root inside the container: give the files back to the owner of the data folder at the end, also after a failure · no effect on a Mac (Docker Desktop), hence `|| true`
trap 'chown -R --reference=/workspace/exporter/data /workspace/exporter/data 2>/dev/null || true' EXIT
cd /workspace/exporter
HH=$(TZ=Asia/Bangkok date +%H)
ROUND=23 # before the first round of the day it can only be a late run of the 23:00 round (its window has closed, so the export exits at once)
for r in @SARA_ROUND_HOURS@; do # filled in by setup.mjs from exporter/src/core/rounds.json (the one place the round hours are written)
  if [ "$((10#$HH))" -ge "$((10#$r))" ]; then ROUND=$r; fi
done
# the worker has no display: force headless over the value in .env (the shell's env wins over .env) · the exit code of the export is the exit code of the job (0 ok, 1 failed, 2 partly)
SARA_HEADLESS=true node src/index.ts export --site sara --report all --round "$ROUND" --json
