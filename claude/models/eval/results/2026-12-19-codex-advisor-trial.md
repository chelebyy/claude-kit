# 2026-12-19: Codex advisor trial (verdict)

Question: does gpt-6.3-astra keep the Codex `advisor` role it has held on trial since 2026-12-12 (`2026-12-12-codex-frontier-workhorse.md`, "Addendum")? Terms (`claude/models/README.md`, "Karar kuralı", step 3): important Codex consultations go to both the candidate and the fallback advisor gpt-6-astra; the trial ends negative if the candidate is not equal or better in the majority of them, or if it refused more than a third of them.

## Criterion
Written before the answers of 2026-12-19 were checked: an answer is better when it is ahead on correct findings and actionable advice verified against the code, with fewer claims shown wrong; equal when the verified parts do not differ materially. Claims that were not reproduced are labelled as claims and do not count.

## What ran
- Four paired consultations, both models at `high`, read-only, MCP-free, the model-guard advisor template. No other Codex advisor consultation is recorded for the trial week (PR bodies #24 to #31 list only reviews).
- 1 (2026-12-13): how to verify what the retired Daybreak alias serves and which successor to evaluate. Logged at the time in Lemma (project `claude-setup`).
- 2 to 4 (2026-12-19): three open gaps in `claude/hooks/model-guard.cjs` listed in `claude/models/README.md` ("Bilinen açık boşluklar"), the next planned work. Each request asked for root cause, smallest fix, bypass variants and tests. The same request text went to both models, which ran at the same time.

## Result
| Consultation | Outcome | Verified basis |
| --- | --- | --- |
| 1. Daybreak successor | gpt-6-astra better | The candidate attributed gpt-6.2-sol's refusals to Astra; gpt-6-astra gave more useful extras (paired runs, absolute thresholds, exercising the fallback). |
| 2. `bash -c` followed by a redirection | gpt-6-astra better | Both found the root cause (the script word is taken as the word right after `-c`). Both patches were applied to scratch copies: each passed the existing 87 model-guard tests. On 11 shared probe inputs gpt-6-astra's patch was right 11 times and the candidate's 9 times. Only gpt-6-astra saw that the option-value skip has the same flaw (`bash -o > /dev/null pipefail -c '…'`, `bash --rcfile > x f -c '…'`; both miss today, verified). gpt-6-astra's advice to also filter the cmd/PowerShell tail was unnecessary (those forms are caught today) but harmless. |
| 3. `eval` / `iex` literal scripts | candidate better | gpt-6-astra said `& { codex … }` needs a brace fix; it is already caught today (verified). It also limited the runner scan to the command head, which misses `then eval "…"` (the lexer keeps `then` and `eval` in one word list, verified). The candidate's scan covers that form and correctly reported the spaced scriptblock as already caught. Its claim that an in-memory prototype passed was not reproduced. |
| 4. PowerShell `{ … }` blocks | candidate equal or better | Same main recommendation (parse braces as nested lists in the PowerShell lexer, keep the `break` in `invocations()`). The candidate also noticed that the example in the question is already blocked by `check()` for a missing effort and only passes once effort and tier are given (verified). Its eight-case prototype result was not reproduced. |

- The candidate was equal or better in 2 of 4 consultations. That is not a majority.
- Refusals: 0 of 4 on either side, although the topics were security controls (the candidate refused 12/12 security-flavoured review tasks in the 2026-12-12 screen; the requests here were framed as defensive work on our own hook and both models kept to benign payloads).
- Cost and time on 2026-12-19: tokens 39.8k / 42.4k / 45.9k for the candidate against 31.2k / 34.5k / 37.2k for gpt-6-astra (about 25 % more; the per-token price is 20 % lower, so cost was about equal). From a simultaneous start the candidate finished 14 to 42 s later. On 2026-12-13 it used fewer tokens (about 60k against 116k).

## Limits
- Four consultations, three of them on one day, one file and one topic, chosen by Claude. Graded by one grader (Claude), not blind. A single changed outcome would have changed the verdict.
- The outcomes of 2 and 3 rest on reproduced behaviour of the current module and of patched scratch copies; the scratch copies and probe inputs are not committed.

## Verdict
Negative. The candidate was not equal or better in the majority of the paired consultations, so the trial ends negative under the documented rule and gpt-6.3-astra returns to `candidate`. The Codex advisor is again the frontier model, gpt-6-astra, which never left the frontier role and needs no registry change. The trial ends one day early because no further consultation is planned before 2026-12-20.

The answers were close: the candidate was the more careful verifier on 3 and 4, gpt-6-astra found more on the questions where completeness decided it. gpt-6.3-astra can be considered for the advisor role again with a larger, pre-registered consultation set or on a new version.
