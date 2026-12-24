# 2026-12-24: gpt-6.3-astra scene-author trial (verdict)

Question: does `gpt-6.3-astra` keep the project-scoped `scene-author` role after the trial that the user opened on 2026-12-19? Terms: `2026-12-19-scene-author-trial.md`, "Monitoring until 2026-12-26". The trial ends negatively if refusals or timeouts repeat, if the user rejects most of the scenes, or if the user asks to end it.

## Decision

Positive, by user decision on 2026-12-24. The user said they are satisfied with the scene work and asked for the approval to be permanent in this role. `trialUntil` is removed from the registry entry. The decision is recorded two days before the trial date so that the role does not lapse on 2026-12-26.

The approval is still a user decision outside the documented gate (`claude/models/README.md`, "Karar kuralı", "Kullanıcı kararı"). The conditions listed as not met in the trial write-up are still not met: there is no independent ranking for this kind of work, no locked task set and no threshold written before the numbers.

## What the trial log shows

The log is kept in the video project (`docs/sahne-yazari-deneme.md`), not in this repo. It has five rows, written on 2026-12-19 and 2026-12-20, for two videos:

| Row | Work | Checks | User | Refusal or timeout |
|---|---|---|---|---|
| 1 | First draft of a film file (439 lines) | all four passed, no fix needed | not used: the user changed the direction, not a quality rejection | none |
| 2 | Same film in a new style (1403 lines) | all four passed, no fix needed | superseded by rows 3 and 4 | none |
| 3 | Revision 2 from user notes | type check, render and flash check passed; determinism check failed on 4 of 14 sampled frames | superseded by row 4 | none |
| 4 | Revision 3 from user notes (1955 lines) | type check, render and flash check passed; determinism check failed on 5 of 15 sampled frames | kept (user approved the final video) | none |
| 5 | A second, new video in three revisions | all four passed; Claude changed one line | kept | none |

- Scenes kept: both finished videos. Scenes rejected for quality: none.
- Refusals and timeouts: none in five rows.
- Token use per request: about 50k to 133k.
- The determinism failures in rows 3 and 4 were small pixel differences (at most 15 of 255) in the recorded-video area. They were independent of the GPU setting and did not come from video decoding. The project log treats the cause as open and possibly outside the scene code. They are not counted against the model here, and they are not resolved either.
- Reviews of the scene code in rows 3 to 5 (Codex general review, a Claude reviewer on row 5) reported no findings.

## Limits of this evidence

- The log stops on 2026-12-20. The user reports further use after that date ("I am trying it visually and I am satisfied", 2026-12-24); that use is not in the log, so it is the user's observation, not a recorded measurement.
- Five rows, two videos, one project and one judge (the user). The rows are not blind; only the three scenes before the trial were chosen blind.
- No comparison with another model was run during the trial.

## What does not change

- The role covers read-only scene code for the listed video project only, at `high`, through the exact call form that `model-guard` enforces. The project list stays in the user-level `~/.claude/models/project-roles.json`.
- The model gets no other role from this decision. The user noted that others call it good at code review; that is not evidence here, and a review role would be decided only by our own measurement.
- It still refuses security-flavoured work under the standard program, and it used about four times the input tokens of `gpt-6-astra` on the hard code set (`2026-12-12-codex-frontier-workhorse.md`).
- `gpt-6.1-sol` keeps the `workhorse` role. With the trial over there is one model in the `scene-author` role and no trial in it.

## Way back

The user can end the approval at any time; the entry then returns to `candidate`. Repeated refusals, timeouts or rejected scenes are reported to the user as they happen.
