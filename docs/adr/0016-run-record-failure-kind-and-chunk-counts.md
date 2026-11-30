# `_run.json` records why a report failed and how a chunked report went (add-only), and a failed round reads as one fact

2026-12-01 · **Decided 2026-12-01; implemented in PRs #9–#12 (stacked), not yet released.** Context: the 25–28 Nov 2026 incident (DNS down, rounds that never ran) and the cancelled-history gap of May 2026 (an empty answer treated as "nothing there").

**Decision:** add keys to `_run.json`. **Add-only** — no existing key is renamed, removed or re-typed; files written before this change stay readable and readers treat a missing key as "unknown".

- `reports[id].errorKind` on a failed report: `login | dns | network | form | other`. Decided by the **cause**, not by the step that failed (a login that fails because DNS is down is `dns`). Worked out once, in `recordRun()` (the single place every Site records through), from the redacted error text (`core/failure-kind.ts`). A kind the caller already set is kept.
- `reports[id].chunks { total, withData, empty }` and `reports[id].emptyRanges [{from, to}]` on an ok report. Dates and counts only — never cell values or guest data. `emptyRanges` appears only when some chunk was empty and is capped at 50 entries while `chunks.empty` always counts all of them. HotelTime: real date chunks. FoodStory: an empty report is one empty chunk with its whole range; otherwise one chunk per file (it only splits at the row cap, and an empty part leaves no file, so empty parts of a split cannot be counted).
- `runs[i].failure { kind, failed, total, byKind }` when a run had failures (kind = most common; ties: dns > network > login > form > other) and `runs[i].skipped { count, reports }` (reports capped at 50) when it skipped reports. The top-level `skipped` list is unchanged.

**Why:** one DNS outage produced 290 "problems" in the coverage output, because each failed report carried only free text and every reader had to guess the cause. And a silent empty answer (the cancelled-reservations page returning an empty table instead of an error) was indistinguishable from a real empty one; counts of empty chunks make that visible and comparable between runs. Readers (the exporter's own `status`/Discord, `hoteltime-schema`'s coverage check and its planned D1 gap table) can now group by cause instead of parsing text.

**Options not chosen**
1. *Let every reader classify the text itself.* Each reader would need the same fragile pattern list, and a change of Playwright's wording would break them differently. One classifier at the single recording point is cheaper to keep right.
2. *A new file next to `_run.json`.* Two files to keep consistent per round; `_run.json` is already the contract readers use.
3. *Record the failure only per round, not per report.* The coverage check works per report and per day; the round summary alone cannot tell which reports a DNS outage hit.

**Consequences**
- Classification is by text pattern, so a wording change upstream (Playwright/Chromium) degrades to `other`, never to a wrong specific kind. Our own error classes that are not listed (ScrapeError, RowCapError, GateError, VerifyError, XlsxError, …) are `other` on purpose.
- A round that is never started leaves no trace in `_run.json` at all (27–28 Nov 2026); that case is not covered by these keys. `exporter status` detects it from the schedule (`HOTELTIME_ROUNDS`), and a heartbeat from outside the machine is out of scope here.
- The wrapper text for "login failed for the whole round" still has the old Thai wording and stays recognised; the move to English-only user-facing text is a separate step that must keep recognising it.
- **Release rule:** the key names are announced to `hoteltime-schema` and confirmed before the code is installed on the Ubuntu machine. Their gap table in D1 (`ht_gold_data_gaps`, defined on the 23:00 round) starts after these keys are merged.
- Out of scope: a pre-check that the sites are reachable before a round, English-only messages, and `status`/Discord grouping lines by kind — separate tickets of the same plan (`.scratch/exporter-run-record-v2/`).
