# claude-opus-5-6: main and reviewer trial by user decision (2026-12-22)

## Decision

The user approved `claude-opus-5-6` on 2026-12-22 for the `main and reviewer (alias opus)` role. The approval is a user decision outside the documented gate (`claude/models/README.md`, "Karar kuralı", "Kullanıcı kararı"). The trial runs until 2026-12-29 (`trialUntil`), and step 3 (monitoring and the way back) applies unchanged. `claude-opus-5-5` keeps its role and its entry, and is the fallback.

The session that wrote this entry ran on `claude-opus-5-6`. It did not assess the model; the decision is the user's.

## Conditions not met

- **Independent ranking (step 1):** not read.
- **Fit in our environment (step 2):** not measured. There is no run on our task set, so pass rate, rule violations, refusals, time and cost against `claude-opus-5-5` are unknown.

## Monitoring until 2026-12-29

Claude records:

- high and critical review findings in code the model wrote;
- real findings the model missed as a reviewer that the Codex review caught;
- work that was refused, got stuck or timed out;
- quota use and the user's own observations.

The model returns to `candidate` if refusals or stuck work repeat, or if the user asks.

## At the end of the trial

- **Positive:** `trialUntil` is removed and `claude-opus-5-5` becomes `retired`.
- **Negative:** `claude-opus-5-6` returns to `candidate`. The `opus` alias is resolved by Claude Code, not by the registry, so work that must stay on `claude-opus-5-5` then has to name that ID in full.
- **No decision by the end of 2026-12-29 (UTC):** `model-guard` denies `claude-opus-5-6`, and also the `opus` alias, `opusplan` and `default`, until the decision is recorded.

The model that is on trial does not make the final decision about itself: a session running on it prepares the evidence and the user decides.
