# claude-opus-5-6: main and reviewer approval by user decision (2026-12-22)

## Decision

On 2026-12-22 the user approved `claude-opus-5-6` permanently for the `main and reviewer (alias opus)` role. The user first asked for it to be added as an approved model, was told that the documented path for a user decision is a 7-day trial, and then asked for the approval to be permanent. The entry therefore has no `trialUntil`.

This is a user decision outside the documented gate (`claude/models/README.md`, "Karar kuralı"). It is a one-off exception and does not change the rule for other models.

`claude-opus-5-5` stays `approved` as the fallback. The user did not ask to retire it.

The session that wrote this entry ran on `claude-opus-5-6`. It did not assess the model; the decision is the user's.

## Conditions not met

- **Independent ranking (step 1):** not read.
- **Fit in our environment (step 2):** not measured. There is no run on our task set, so pass rate, rule violations, refusals, time and cost against `claude-opus-5-5` are unknown.
- **Trial (step 3):** skipped by the user's decision. The approval does not expire, so no hook asks for this decision to be looked at again.

## Way back

If the user withdraws the approval, set the entry to `candidate`. The `opus` alias is resolved by Claude Code, not by the registry, and `model-guard` allows it while any Opus entry is approved, so work that must run on `claude-opus-5-5` then has to name that ID in full.
