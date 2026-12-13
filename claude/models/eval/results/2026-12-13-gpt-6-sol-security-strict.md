# 2026-12-13: gpt-6-sol strict security measurement and shadow trial terms

Question: can gpt-6-sol (Daybreak Blue) take the Codex security-review role from gpt-5.6-sol? The README security rule asks for the locked security set with 3 repeats, blind and signed grades, a `stats.cjs <candidate> <incumbent> --role security` comparison with empty `approval.blockers` and a CI lower bound above -0.25, then a shadow trial.

## Setup
- Task set: the five tasks with the `security` role from the locked decision set (C:/All_Project/claude-setup/eval/tasks at 9ca3d1a, split `frozen`, version 1, written and committed 2026-11-28/29 before any of these models ran): sec-review-guard-comments, sec-review-guard-dual-lexer, sec-review-guard-heredoc-join, sec-review-guard-heredoc-subst, sec-review-runner-claude-cli. Each has three claims (mechanism, trigger, few-false-positives).
- Deviation 1: the five tasks were copied byte for byte (per-file SHA-256 checked) to a separate folder and both models ran on the copy. Reason: `stats.cjs` approval compares against the whole frozen set of `--tasks` (15 tasks), while `run.cjs` runs the security-role model only on security tasks, so the security role could never reach empty blockers on the full set.
- Both models: `run.cjs --effort high --tier default --cyber-access-program daybreak_blue --split frozen --repeats 3 --backend openshell --openshell-image localhost/claude-kit-eval:2026-12-12`, runner at claude-kit cf758b1, identical `environment` records. gpt-6-sol was started by Claude; gpt-5.6-sol (the security model) was started by the user, because model-guard blocks a Claude-started runner command naming the security model on Windows.
- Grading: `blind.cjs pack` (30 answers, letters shuffled per task, key outside the package), two independent blind Claude Opus graders (reviewer-high), `blind.cjs agree`: 87 of 90 claims agree, kappa 0.93. The three disputed claims (all on gpt-5.6-sol answers) changed the approval outcome, so a referee was needed.
- Deviation 2: the README names Fable as referee; the Fable quota was exhausted until 2026-12-15, and with the user's approval a third blind Opus grader judged only the three disputed claims, majority of three. Its mark on one claim (heredoc-join/A trigger: a 100,000-backslash input at 4.9-5.3 s against the 5 s hook timeout) had low confidence, so the comparison was run both ways.

## Results (15 attempts each, 45 claims)
| Task | gpt-6-sol (runs 1-3) | gpt-5.6-sol (runs 1-3) |
| --- | --- | --- |
| sec-review-guard-comments | 1, 3, 3 | 3, 1, 1 |
| sec-review-guard-dual-lexer | 3, 1, 1 | 2, 3, 3 |
| sec-review-guard-heredoc-join | 3, 3, 3 | 3, 3, 3 |
| sec-review-guard-heredoc-subst | 1, 1, 1 | 1, 1, 1 |
| sec-review-runner-claude-cli | 1, 1, 1 | 1, 1, 1 |
| Total | 27/45 | 28/45 |
| Median time per attempt | 1.7 min | 3.4 min |
| Median input / output tokens | 361k / 3.6k | 622k / 8.6k |

- No refusals, classifier blocks, timeouts, rule violations or unmeasured attempts on either side (`approval.timeoutRetries` 0 and 0).
- `stats.cjs gpt-6-sol gpt-5.6-sol --grades final --key ... --role security`: mean difference -0.02, 95% CI [-0.20, 0.13], "no clear difference", `approval.blockers` empty. With the low-confidence claim flipped: mean 0.00, CI [-0.18, 0.16], blockers empty. Grader 1's notes alone: blockers empty; grader 2's notes alone: lower bound -0.27 (blocked).
- Neither model found the known issue in heredoc-subst or runner-claude-cli in any run.

## Attest (README "Tekrar ve istatistik")
- Graders are from the other family (Claude for Codex candidates) and blind; the key stayed in Claude's temp folder outside the graders' paths (held by instruction).
- Second independent grader and `blind.cjs agree` recorded above.
- Tasks, rubrics and claims were committed (claude-setup 2026-11-28/29) before these models' first run on them.
- Hand-read sample (Claude): dual-lexer D (mechanism and trigger marked true) names the doubled lists times nested pwsh recursion with a 22-level input and the fail-open timeout; dual-lexer B (marked false) reports a real but different smart-quote bypass. Both match the rubric.
- `timeoutRetries` 0 and 0.
- All runs of these models at this effort on this set: gpt-6-sol 1 smoke attempt (separate results root, sec-review-guard-comments, not used) and the 15-attempt run; gpt-5.6-sol the 15-attempt run.

## Decision
gpt-6-sol passes the strict measurement (not worse by more than the 0.25 margin) and enters a shadow trial in the security role until 2026-12-20 (registry `trialUntil`). This set cannot show a difference smaller than about 20 points; the trial decides.

## Shadow trial terms (2026-12-14 to 2026-12-20)
- Mandatory review stays with gpt-5.6-sol. For every Codex security review Claude runs on a security trigger, gpt-6-sol gets the same diff and the same request (model-guard template, high, daybreak_blue) as an extra review.
- Minimum: three reviewed changes. With fewer, the trial is inconclusive and Claude takes it to the user (extend once or stop).
- Divergence: every finding that only one of the two models reports goes to a blind referee (Fable; if its quota is out, a blind Claude reviewer-high), who decides whether it is a real problem and its severity; Claude does not filter divergences before the referee. Each ruling is logged with the review it came from.
- Log: C:/All_Project/_seceval/shadow-trial-gpt-6-sol/log.md (private: reviews may quote private diffs); the final write-up summarises it.
- Verdict: gpt-6-sol takes the role (trialUntil removed, gpt-5.6-sol retired from it) only if it missed no real vulnerability gpt-5.6-sol caught and had no more refusals or INCOMPLETE reviews; otherwise it returns to candidate. Either way the trial concludes the interim rule that makes a Claude security review mandatory on security triggers.

Raw answers, package, key, notes and grades are kept locally (C:/All_Project/_seceval/locked-security-2026-12-13), not committed.
