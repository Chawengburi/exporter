#!/bin/bash
# RETIRED (ADR-0017): this schedule no longer runs and is never enabled by `windmill/setup.mjs` (it only switches off a copy that already exists).
# Extraction rounds replaced it: `foodstory_export_round` (HotelTime 04/08/12/16/20/23, FoodStory 08/12/16/20/23, each with a retry 30 minutes later).
# If someone starts this script by hand: do nothing, say why, succeed.
echo "foodstory_export_daily_catchup is retired — use foodstory_export_round (rounds), or run the exporter by hand with --daily / --date / --from --to" >&2
exit 0
