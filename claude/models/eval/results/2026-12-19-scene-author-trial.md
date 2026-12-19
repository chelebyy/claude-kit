# gpt-6.3-astra: scene-author trial by user decision (2026-12-19)

## Decision

The user approved `gpt-6.3-astra` on 2026-12-19 for a new, project-scoped `scene-author` role. The approval is a user decision outside the documented gate (`claude/models/README.md`, "Karar kuralı", "Kullanıcı kararı"). The trial runs until 2026-12-26 (`trialUntil`), and step 3 (monitoring and the way back) applies unchanged. Only effort `high` is approved, because it is the only effort that was measured.

## What the role allows

The role covers Remotion scene code for one video project, written one scene file at a time:

- The model runs as a read-only consultation: `codex exec -s read-only` with `--no-subagents --disable multi_agent_v2`, the request on stdin, the MCP-free flags and no cyber program.
- The working folder (`-C`) is Claude's temp folder, as for the advisor role. The model reads the project's components and brief by the absolute paths given in the request.
- No project configuration loads. With `--ignore-user-config`, Codex does not read the trusted-project list, so it skips every `.codex/config.toml` (MCP servers, hooks) as untrusted. This was measured on 2026-12-19 with codex-cli 0.179.0 on Linux:
  - An MCP server defined in a temp folder and in a temp git repo did not start.
  - A project marked `trusted` in the user config showed the same "untrusted project-local configuration is disabled" warning.
- The model returns the code as text. Claude places it in the project and runs the project's checks: type check, render, flash QA and determinism.

`model-guard` allows only the exact call form, and only in Claude Code sessions whose project folder is listed for the role. That list is the user-level file `~/.claude/models/project-roles.json`, which is not in this repo. A listed project's sibling worktrees can be covered with a `<folder>-*` entry. With no list, the role is usable nowhere. The guard denies these uses:

- delegated work with a write sandbox;
- `codex review`;
- codex-rescue;
- the cyber program;
- any other effort;
- any other working folder, or a session whose project folder is not listed.

## Evidence

The evidence was collected on 2026-12-19 in a private folder that is not in this repo. Claude wrote three scene briefs. The candidate (`high`) and `gpt-6.1-sol` (`xhigh`, the workhorse) each answered every brief once with the read-only call form. Claude rendered the returned code without changing it. The user then chose between side-by-side videos without knowing which model made which. The answer keys were checked against the user's recorded choices.

| Scene | Content | User's blind choice |
|---|---|---|
| 1 | Abstract divider and counter | Candidate |
| 2 | Kinetic type | Neither (both rejected) |
| 3 | Highlight over a real app recording | Candidate |

- All six scene files passed the type check, flash QA and the determinism check.
- Token use was 16–18k per scene for the candidate and 20–25k for `gpt-6.1-sol`.
- In a separate image comparison, the user chose `gpt-6.1-terra`. No image role is opened.

## Conditions not met

- **No independent ranking (step 1).** No public index measures this kind of work.
- **No locked task set, and no threshold written before the numbers (step 2).**
- **Small sample.** There were three scenes, with one run each and one judge (the user).
- **Unequal efforts.** The candidate ran at `high` against `gpt-6.1-sol` at `xhigh`.
- **Not reproducible.** The evidence was collected with the read-only advisor call form while the installed registry still listed the model as the advisor. The `advisor` trial had ended earlier that day.
- **Known from earlier measurements:**
  - it refuses security-flavoured work;
  - it used about 4× the input tokens of `gpt-6-astra` on the hard code set (`2026-12-12-codex-frontier-workhorse.md`).

## Monitoring until 2026-12-26

For every scene the candidate writes, Claude records:

- whether the code passed the project's checks;
- whether the user kept the scene;
- any refusal or timeout;
- token use.

The trial ends negatively if any of these happens:

- refusals or timeouts repeat;
- the user rejects most of the scenes;
- the user asks to end it.

In that case the model returns to `candidate`. A positive end removes `trialUntil`. `gpt-6.1-sol` stays the fallback for scene code and keeps its `workhorse` role.
