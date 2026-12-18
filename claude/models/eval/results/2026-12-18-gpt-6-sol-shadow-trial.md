# 2026-12-18: gpt-6-sol shadow trial in the security role (verdict)

Question: does gpt-6-sol take the Codex security-review role from gpt-5.6-sol? Terms: `2026-12-13-gpt-6-sol-security-strict.md`, "Shadow trial terms". gpt-6-sol takes the role only if it missed no real vulnerability gpt-5.6-sol caught and had no more refusals or INCOMPLETE reviews.

## What ran
- Five reviewed changes, all claude-kit, 2026-12-17 to 2026-12-18 (minimum three): the native Linux OpenShell backend (`31ecc92` and its fix rounds; `4c5ce70`; `3cd73b9` and fixes with a full re-review; `a48376a`) and the Linux task-author launcher (`da90501` and its fix rounds, two full re-reviews).
- Each review: gpt-5.6-sol (mandatory) and gpt-6-sol (extra) on the same diff with the same request, high, daybreak_blue, `security-review-gate`, model-guard template.
- Every finding only one model reported went to a blind Fable referee, who ruled whether it was real and its severity. The per-review log with every ruling is kept locally (it quotes the reviewed diffs), not committed.

## Result
| Change | Real findings only gpt-5.6-sol caught | Real findings only gpt-6-sol caught |
| --- | --- | --- |
| 1. OpenShell backend + fix rounds | 2 low (documentation accuracy) | 1 low |
| 2. README environment-comparison rule | 1 orta (the README was the only control that kept runner, policy and OpenShell versions equal between candidate and incumbent) | none |
| 3. Linux: Codex candidates only on OpenShell | 2 low (one rated orta by the model, düşük by the referee) | none |
| 4. README follow-up | none | none |
| 5. Task-author launcher + fix rounds | 6: 3 orta, 2 orta-yüksek (a readable launch script counted as closed; policy checks on a filtered tool name, a regression of an earlier fix), 1 low | 1 orta |

- Both models also agreed on several findings (shell-wrapper bypass of the launch guard, the probe exit-code finding, the Windows `.com` skip, the first-copy-only host lookup, the silent 64-copy cap), which needed no referee.
- Referee ruled not real: 4 of gpt-5.6-sol's lone findings (two reported yüksek on operator-only in-process code, one low, one documented limit) and 3 of gpt-6-sol's (one reported orta, two low).
- Refusals, classifier blocks, INCOMPLETE reports: none on either side.

## Verdict
Negative. gpt-6-sol missed real findings that gpt-5.6-sol caught in changes 2 and 5, among them two rated orta-yüksek by the referee in security-control code, so it does not take the role and returns to `candidate`. gpt-5.6-sol keeps the security role. Changes 1 and 3 alone would not have decided it (the misses there were low documentation findings).

The trial ends on 2026-12-18 instead of 2026-12-20: the minimum of three changes is met, and further reviews cannot undo a miss. gpt-6-sol was not run on the change that records this verdict, because the change concerns its own entry and cannot alter the outcome.

As the terms set out, the trial also concludes the interim rule that made a Claude security review mandatory on every security trigger while gpt-5.6-sol held the role without a strict measurement: it now has one (28/45 as the incumbent on 2026-12-13, beside gpt-6-sol at 27/45) and has held the role against a measured candidate in the shadow trial. A Claude security review stays mandatory in the cases CLAUDE.md lists independently of this rule (the Codex security review could not run, was not trustworthy, or ran only with the model that wrote the code).

gpt-6-sol can be considered again on a new version or a new locked security set, through the full security rule (strict measurement and shadow trial).
