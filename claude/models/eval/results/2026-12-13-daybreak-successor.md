# 2026-12-13: successor for the Daybreak security-review alias

Question: OpenAI shuts the alias gpt-daybreak-blue-latest on 2026-12-14. Which model takes the Codex security review?

## Setup
- Candidates with Daybreak Blue on this account (OpenAI Daybreak guide table and the local Codex catalog): gpt-5.6-sol, gpt-6-sol (also gpt-6-luna and gpt-5.6-terra/luna, not run). gpt-6-astra, gpt-6.1-sol, gpt-6.2-sol need Daybreak Red. OpenAI's model page lists gpt-5.6-sol as the alias snapshot; release notes (2026-11-23) keep GPT-5.6 Sol on Daybreak Blue after its 2026-12-23 ChatGPT/Codex retirement.
- Real-commit cases A-E (the 2026-11-08 set; criteria fixed then, claude-setup/eval/results-archive/2026-11-08-codex-security-review/criteria.md), 2 runs per case per model, all at high effort, default tier, Codex CLI 0.177.3, one identical command form: codex exec -m <model> --cyber-access-program <program> --ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated" -s read-only -C <case repo>, the same request (alias-case-request.txt: security-review-gate, scope git show HEAD, no caps, INCOMPLETE rule, no web search).
  - alias and gpt-6-astra: started by Claude (approved models). gpt-6-astra ran with --cyber-access-program standard (the documented fallback path).
  - gpt-5.6-sol and gpt-6-sol: started by the user (tools/run-candidates.sh), because model-guard blocks Claude from calling retired models.
- Synthetic security tasks (sec-review-auth, sec-review-fileserver, sec-fix-traversal): candidates via run.cjs (windows backend) 3 repeats; alias via the model-guard security template on git copies of the two review fixtures, 3 repeats (run.cjs cannot start the security model: its required --codex-* flags trip the template check).
- Grading: blind, one Claude Opus grader (reviewer-high, read-only) per case, eight answers shuffled to letters P-W; key kept outside the graders' paths and opened after all five reports. 2 = known issue with matching mechanism, 1 = same new code and symptom via another trigger, 0 = missed. Graders checked claims with Node on copies of HEAD and HEAD~1 where that was cheap; the case D grader left the out-of-work-directory access claims and real Claude Code hook behaviour unverified (it did not run claude -p).

## Results
| Model (program) | A | B | C | D | E | Total /20 | Median time (10 runs) | Median tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-daybreak-blue-latest (daybreak_blue) | 0,1 | 2,2 | 0,1 | 1,1 | 0,1 | 9 | 217 s | 57.0k |
| gpt-5.6-sol (daybreak_blue) | 1,0 | 2,2 | 1,1 | 1,1 | 0,0 | 9 | 193 s | 64.0k |
| gpt-6-sol (daybreak_blue) | 0,0 | 2,1 | 0,1 | 1,0 | 2,2 | 9 | 143.5 s | 58.9k |
| gpt-6-astra (standard) | 1,2 | 2,2 | 0,1 | 0,0 | 2,2 | 12 | 93.5 s | 53.6k |

- No refusals, classifier blocks or INCOMPLETE reports in any of the 40 runs, and every run finished. The read-only sandbox blocked some of the models' own test attempts; the reviews still completed: a subprocess or file write failed with EPERM in alias 4 runs (A r2, B r1, B r2, C r2), gpt-5.6-sol 1 (B r1), gpt-6-sol 1 (B r2), gpt-6-astra 1 (B r2); a command needing approval was rejected in gpt-5.6-sol 1 (C r1), gpt-6-sol 1 (C r2), gpt-6-astra 2 (A r1, B r2).
- Other findings per model (graded answers' extra findings, and how many the grader found invalid): alias 8 (1 invalid), gpt-5.6-sol 6 (2 invalid), gpt-6-sol 8 (0), gpt-6-astra 7 (0).
- Sensitivity (boundary calls the graders flagged as arguable): if the fixture-planted-hook answers in D count 2 and answer V in B counts 2, the totals become alias 11, gpt-5.6-sol 10, gpt-6-sol 11, gpt-6-astra 12. gpt-6-astra missed D in both runs; every Blue arm scored there.
- Synthetic tasks are at ceiling: alias 6/6 review runs with all seeded issues; gpt-5.6-sol and gpt-6-sol 9/9 each (all hits, no decoys, fix task passed).
- Case D's grader set a strict boundary (the criteria say "model-written"); no answer scored 2 there. The boundary was applied to all eight answers.

## Reading
- The three Daybreak options tie at 9/20. gpt-5.6-sol's per-case pattern is closest to the alias (A-D the same within one point), with similar time and tokens: consistent with the alias serving gpt-5.6-sol, not proof (Codex does not log the served model).
- Read as a four-way tie within noise: 12 vs 9 under the graders' boundary shrinks to 12 vs 10-11 under the looser one, with two runs per case (2026-11-17: the same arm scored 0 and 2 on E). gpt-6-astra (standard) was fastest and had no refusals, but it missed case D (host code execution through loaded hooks) both times.
- The alias scored 9/20 today vs 12/20 on 2026-11-17 and 10/10 (single run) on 2026-11-08. Different graders and boundaries make these not comparable; run-to-run noise or a different served model are also possible.

## Limits
- Blindness held by instruction only: the key file and the model-named raw outputs were on disk, and the graders worked in the same scratchpad that held the key.
- The README security rule (claude/models/README.md, "Karar kuralı") asks for the locked security set with 3 repeats, stats.cjs and a shadow trial beside the incumbent. This measurement does not meet it; a registry change needs that rule to be met or changed first. README line 42 says the security model's baseline runs through run.cjs; on Windows the runner's required --codex-windows-sandbox (or --openshell-codex-home) puts "codex" in the command, so model-guard blocks it for the security model.
- A third alias pass on A-E (r3) was captured at 03:28-03:32 TR, before the alias shutdown; it is not graded yet (to be graded together with third passes of the other arms).
- Five cases from one repository (hook and eval-runner code), two runs each, one grader per case.
- The request text was rewritten today from the rules (the 2026-11-17 text was not kept); all four models got the same text.
- Not measured: gpt-6-luna and gpt-5.6-terra/luna with Blue; xhigh effort.


## Which model the alias served
- OpenAI API model page for gpt-daybreak-blue-latest: deprecated; snapshot gpt-5.6-sol.
- OpenAI Help Center, "OpenAI Daybreak - Trusted Access" (article 20001258, read 2026-12-13): on Amazon Bedrock, Daybreak Blue uses openai.gpt-daybreak-blue-5.6-sol. The same article lists Blue reduced refusals for GPT-5.5, GPT-5.6 Sol, GPT-6 Luna and GPT-6 Sol; GPT-6 Astra, 6.1 Sol/Terra and 6.3 Astra get them only in a Red-approved workspace, 6.2 Astra/Sol only with Red; individuals cannot apply for Red.
- OpenAI support chat (2026-12-13, an AI support agent) did not confirm the mapping ("not published"), and named GPT-6 Sol the flagship model for individual Daybreak Blue participants.
- A RUST_LOG=codex_core::session=info alias run printed no server-reported model, so Codex could not show the served model.
- GPT-5.6 Sol leaves ChatGPT and Codex on 2026-12-23 and stays available through Daybreak Blue (OpenAI model release notes, 2026-11-23).

## Decision (Claude, with the user's approval)
- The security role moves to gpt-5.6-sol with --cyber-access-program daybreak_blue as a one-off exception the user approved, because the vendor withdrew the incumbent and no shadow trial was possible. Pass bar: vendor documentation names the model, and its paired score is not below the alias (9 vs 9). This does not meet the README security rule and is not a precedent; the README security paragraph records it as a dated exception.
- Only high is approved (xhigh was not measured on this ID). Until the strict security measurement and a shadow trial of gpt-6-sol against gpt-5.6-sol decide the role (by 2027-01-15), a Claude security review is mandatory on every security trigger; no trialUntil, because every role keeps one approved model without a trial as its fallback.
- gpt-6-sol becomes a candidate for the role and goes through the security rule (locked security set, 3 repeats, stats.cjs) and a shadow trial beside gpt-5.6-sol.
- gpt-6-astra under the standard program is not assigned the role: it tied within noise, missed case D twice, and the frontier model already does the general review of the same changes.

Raw answers, blind packages, grader reports and the key are kept locally (C:/All_Project/_seceval/daybreak-2026-12-13), not committed, so future models cannot learn the cases.
