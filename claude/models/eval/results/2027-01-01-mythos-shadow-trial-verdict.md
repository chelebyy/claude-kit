# 2027-01-01: shadow trial of claude-mythos-5-2 (verdict) and Gemini Neona (interim counts)

Terms: `2026-12-24-shadow-trial-terms.md`. The trial ran two shadow models beside the mandatory reviews, on the first review round of a change only, and could give neither of them a role.

## Decision

- `claude-mythos-5-2` returns to `candidate` in the registry. Its `security` role string and `trialUntil` are removed, so the shadow line ends when this change is merged and installed, before the planned end date (2027-01-10). The terms asked for this: an ended trial in the `claude` block would also block the model value `default`. The counts below run to 2027-01-01.
- Nothing here recommends a role, as the terms require. A `security` role would still need the full rule in `claude/models/README.md` ("Karar kuralı"): a strict measurement against the incumbent on the new, harder locked security set first, then a shadow trial under that rule. Whether that measurement is worth running is the user's decision.
- Neon is not in the registry, and this change does not touch its trial. It keeps running inside the Gemini review trial until 2027-01-10. Its counts below are interim. Whether that trial continues after 2027-01-10, and with what scope, is the user's decision.
- This write-up was prepared by a Claude session. Mythos is a Claude model, so, as the terms say, the merge of this change and any later decision about Mythos are the user's.

## How the counts were made

- Source: the private trial log, kept outside the repositories because reviews quote private diffs. It covers claude-kit (this repository, public) and three private repositories. This file gives counts only. The log lists each reviewed commit, because a commit a model has reviewed is not a clean task for that model in the harder set.
- Unit: one first-round review of one change. Fix rounds are not shadowed.
- Real: fixed as real, shown by an executable check (test, probe, rendered frames or a computation), ruled real by both blind referees, or reported by two or more reviewers and fixed. Findings that were fixed after reading the code, with no check and no referee, are counted separately as "accepted on reading". They never went to the referees, so they are not confirmed under the terms; they are unrefereed, and the "unrefereed" rows below count them too.
- Incumbent: on the security line, the Codex security review (`gpt-5.6-sol`, `high`, `security-review-gate`); on the code-review line, the Codex general review of that change. In the private video project, where a Claude reviewer was the mandatory other-family review, that reviewer counts as mandatory too. Extra Claude reviewers run above the mandatory reviews are counted apart.
- The tally was made from the log by one Claude subagent and was not independently reviewed. It names 12 entries where the log is unclear. None of them was guessed; each is counted as "unclear" below or left out of a total, as stated.

## Mythos, security line (final)

| | Count |
|---|---|
| Valid first-round runs | 40 changes: claude-kit 22, the private repositories 1 and 17 |
| Runs that did not count | 2, both incomplete (reads outside the allowed folders were denied). One also self-reported an exposure: two unscoped searches showed single lines from evaluation files; it opened none of them. After it, no candidate model was started from the repository that holds evaluation material |
| Refusals, classifier blocks, wrong-model runs, overflows, timeouts | 0 |
| Real incumbent findings that Mythos missed | 9 not reported (1 of them a partial miss), plus 7 that it wrote as notes it did not count as findings; 2 unclear |
| Severity of the 9 missed | 3 yüksek (1 of them the partial miss), 4 orta, 2 düşük |
| Real findings that no mandatory reviewer reported | 19 by Mythos alone (18 düşük, 1 orta); 21 with Neon and no mandatory reviewer; 2 with an extra Claude reviewer only |
| Accepted on reading: fixed, no check, never refereed | 2 |
| Ruled not real, split between the referees, or left to the user | 8 (1 of them from an incomplete run) |
| Unrefereed | 2: the two accepted on reading |

Time: 40 runs have a wall time. Total 10,616 s, median 239 s, range 59–729 s. The CLI's cost field is in the log for 18 runs (2026-12-25 to 2026-12-28): total 49.94, median 2.245; the log does not give the unit.

What the numbers show, without a recommendation:

- Mythos did not reach the incumbent's coverage. The misses include three yüksek findings that the incumbent reported and Mythos did not.
- Its own real findings were almost all düşük. Most were test-strength or documentation gaps, shown by an executable check or by both referees.
- 21 of its findings were reported by the two shadow models together and by no mandatory reviewer.
- It is a Claude model, so it cannot be the other-family review of code that Claude wrote.

## Neon, security and code-review lines (interim, to 2027-01-01)

| | Security line | Code-review line |
|---|---|---|
| Valid first-round runs | 21 (all claude-kit) | 38 (claude-kit 19, the private repositories 1 and 18) |
| Runs that did not count | 1 invalid (the orchestrating session edited the worktree while the launcher was copying it; rerun validly); 1 launcher refusal before any model ran | 3 overflows (13, 12 and 21 findings; not processed, as the terms require); 1 change where both runs came back empty |
| Real incumbent findings missed | 7; 1 partial | 15; 1 unclear |
| Real findings no mandatory reviewer reported | 28 by Neon alone; 18 with Mythos; 2 with an extra Claude reviewer only | 36 by Neon alone (each shown by an executable check); 13 with Mythos; 3 with an extra Claude reviewer only |
| Accepted on reading: fixed, no check, never refereed | 0 | 12 |
| Ruled not real, split, or left to the user | 4 | 5 |
| Unrefereed | 1 part of a finding | 19: the 12 accepted on reading, and 7 others (2 of them fixed, with the two-referee ruling still pending) |

- Four of Neon's solo findings were reported by both of its runs on the same change. Across the two lines Neon has 60 distinct solo findings, not 64.
- Time: individual times are in the log for only 11 of the 59 valid runs (total 4,158 s, median 403 s). The log has no token or cost figures for Neon.

## Limits of this evidence

- The reviews were not blind: the orchestrating session knew which model wrote each report. Only the referees were blind.
- From 2026-12-28 on, changes to the evaluation process and the runner were not shadowed ("evaluation content"); before that date, some were. So the two lines saw different mixes of changes over time.
- Mythos ran only where a Codex security review ran, and Neon only in the listed project folders. The private repositories differ in size and kind, so the counts are not comparable between lines.
- Several findings were fixed before they were refereed, and some referee rulings are still pending. A pending ruling closes nothing.

## What changes with this file

- `claude/models/registry.json`: `claude-mythos-5-2` becomes `candidate`, with no role and no `trialUntil`, and its evidence points here. `model-watch` stops printing the shadow-trial line for it, and `model-guard` denies a `claude -p` or Agent-tool call that names this id, because the model is no longer approved. Known limit, older than this change and true for every unapproved Claude model: `model-guard` checks only the model named in the call. A `claude -p` call with no `--model`, or with `--model default`, runs the account's default model and passes; so does a call that chooses the model in another way the guard does not read. The account default is not this model. Removing `trialUntil` also ends the side effect by which an ended trial blocked `default`; the terms wanted that side effect gone.
- `claude/CLAUDE.md` ("Gölge denemeler") and `claude/models/README.md` (the dated exception) say that the Mythos line ended. The Neon line and the referee rules stay until 2027-01-10.
- The installed copies under `~/.claude` change only when the installer runs again after the merge.
