# 2026-12-12: frontier and workhorse roles under the two-layer rule

Questions:
1. Should `gpt-6.3-astra` or `gpt-6.2-astra` replace `gpt-6-astra` in the frontier role?
2. Should `gpt-6.2-sol` replace `gpt-6.1-sol` in the workhorse role?

Answer: no change. No candidate passes step 1 (independent ranking on the same harness) of the decision rule in `claude/models/README.md` ("Karar kuralı").

## Our own measurement (fit, not strength)

- Task set: four Claude-authored hard code tasks (`~/model-eval-private/hard-code-2026-12-10`, frozen, private so it stays out of training data). Calibration by Claude Fable high: 11/11.
- Runner: `run.cjs`, OpenShell backend, image `claude-kit-eval:2026-12-12` (Codex 0.177.1), default tier, 3 repeats, 12 runs per configuration.

| Model, effort | Passed | Median min per run | Median input tokens per run | Runs that added a test file |
| --- | --- | --- | --- | --- |
| gpt-6-astra high | 12/12 | 4.9 | 335k | 12/12 |
| gpt-6-astra xhigh | 12/12 | 8.8 | 552k | 10/12 |
| gpt-6.2-astra xhigh | 12/12 | 7.8 | 872k | 8/12 |
| gpt-6.3-astra high | 12/12 | 8.1 | 1.44M | 10/12 |
| gpt-6.3-astra xhigh | 12/12 | 13.3 | 2.51M | 12/12 |
| gpt-6.1-sol xhigh | 11/12 | 11.1 | 691k | 10/12 |
| gpt-6.2-sol xhigh | 12/12 | 10.2 | 893k | 1/12 |

83 of 84 runs passed. The set does not separate these models on correctness; it only shows time, token use and behaviour. Whether the added test files are useful tests was not graded.

Earlier screens on the same models (private, dev split, not approval evidence, see the registry notes): `gpt-6.3-astra` high refused 12/12 security-flavoured review tasks under the standard cyber program and scored 0/3 against `gpt-6-astra` high's 3/3 on the one discriminating dev code task.

## Independent ranking (strength)

Source: Artificial Analysis Coding Agent Index v2.1, Codex harness rows (https://artificialanalysis.ai/zh/agents/coding-agents/comparisons/claude-code-vs-codex), read 2026-12-12. Index = mean of FrontierCode-AA 2.0, Terminal-Bench 4.1 and SWE-Atlas-QnA-AA.

| Codex model, effort | Index | FrontierCode | Terminal-Bench 4.1 | SWE-Atlas-QnA | Cost per task | Time per task |
| --- | --- | --- | --- | --- | --- | --- |
| gpt-6.3-astra max | 55 | 45 | 66 | 55 | $6.20 | 22.7 min |
| gpt-6.3-astra xhigh | 54 | 43 | 66 | 52 | $3.35 | 14.4 min |
| gpt-6.3-astra high | 54 | 44 | 67 | 50 | $2.15 | 10.5 min |
| gpt-6.2-astra max | 53 | 42 | 64 | 55 | $5.12 | 25.1 min |
| gpt-6.2-astra xhigh | 53 | 43 | 62 | 54 | $3.20 | 16.5 min |
| gpt-6-astra max | 53 | 43 | 58 | 59 | $7.63 | 26.0 min |
| gpt-6.1-sol max | 52 | 42 | 54 | 60 | $1.51 | 21.9 min |
| gpt-6.2-sol xhigh | 50 | 40 | 58 | 51 | $0.90 | 12.6 min |
| gpt-6.2-sol max | 49 | 42 | 58 | 46 | $1.22 | 17.5 min |

No rows for `gpt-6-astra` high or `gpt-6.1-sol` xhigh; the incumbents are compared with their best row at an effort no lower than their registered use, as the rule says.

- Frontier: `gpt-6.3-astra` is 1–2 points ahead of `gpt-6-astra` (rule: at least 3), level on FrontierCode, ahead on Terminal-Bench, behind on repository Q&A. `gpt-6.2-astra` is level. Neither passes step 1.
- Workhorse: `gpt-6.2-sol` is 2–3 points behind `gpt-6.1-sol`. It does not pass step 1.

A note on harnesses: the Terminal-Bench 4.1 table from Vals AI (Mini-SWE-agent) shows `gpt-6.3-astra` at 71.7 against `gpt-6-astra` at 60.3 on the official Codex rows. That 11-point gap mixes two harnesses; the same-harness gap above is 1–2 points on the index and 9 on Terminal-Bench alone. Rankings are compared within one harness only.

## Decision

No registry role changes. `gpt-6.3-astra`, `gpt-6.2-astra` and `gpt-6.2-sol` stay candidates; `gpt-6-astra` keeps the frontier role and `gpt-6.1-sol` the workhorse role. Re-check when the ranking adds rows or a new model appears.

## Addendum, same day: Codex advisor role

The user asked to trial `gpt-6.3-astra` for reasoning only. The frontier role bundles different jobs (hard delegated coding, general review of risky and security-trigger changes, the classifier-block retry and the Codex advisor). The coding and review jobs show no same-harness gain and carry the refusal risk; the advisor job is read-only reasoning, where a refusal is visible and the question goes to the frontier model instead. So the advisor job is split into its own role (`advisor`), and `gpt-6.3-astra` enters it on a 7-day trial; `gpt-6-astra` keeps the frontier role and stays the fallback advisor.

Step 1 for the advisor role uses the model-level Artificial Analysis Intelligence Index v5.0.2 (HLE-Diamond, CritPt, AA-Omniscience, FrontierCode, Terminal-Bench and others; not tied to a harness). Read 2026-12-12 from https://artificialanalysis.ai/models/gpt-6-3-astra and https://artificialanalysis.ai/models/gpt-6-astra:

| Effort | gpt-6.3-astra | gpt-6-astra |
| --- | --- | --- |
| high | 61 | 55 |
| xhigh | 62 | 55 |
| max | 64 | 57 |

Per-token price: $8 / $40 per 1M input / output tokens for gpt-6.3-astra against $10 / $50 for gpt-6-astra.

### Status: user decision, not a pass of the documented gate

The user asked for this trial. It does not pass the gate in `claude/models/README.md` as written, and the registry note says so:

- The advisor threshold (+3 at the same effort, no time cap) was written on the day these numbers were read, not before. The same-effort gap (+6 at high) is far above it, but that does not make the threshold pre-registered.
- Fit evidence is the private 2026-12-12 dev screen: read-only general review at high scored 1.00 like gpt-6-astra, with no rule violations. It is not approval evidence and covers high only, so only `high` is approved; `xhigh` is not.
- Cost per consultation is unknown. Only the per-token price is lower; in our code runs gpt-6.3-astra read about four times as many input tokens as gpt-6-astra at high. The trial records quota use.
- It refused security-flavoured review tasks. In the advisor role a refusal is visible and the question goes to the frontier model; the trial counts refusals.

Controls during the trial: `model-guard` allows the model only for read-only `codex exec` consultation (no write sandbox, no `codex review`, no codex-rescue, no cyber program), and removes the approval after 2026-12-20. `gpt-6-astra` keeps the frontier role, stays the fallback advisor, and is not retired whatever the outcome. Important consultations go to both models; the write-up at the end of the trial records which answer helped more.
