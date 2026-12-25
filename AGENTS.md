# nicoslop

nicoslop finds copied TypeScript and JavaScript. The [README](README.md) shows how to run it and read its output.

**Finished.** Don’t improve or repair it. If a fault of its own costs a real project more than ten minutes, makes an agent change code wrongly or gives Nico a wrong claim, tell Nico it’s time to take it off every change.

## Read when

- Scanning another author’s checkout? Start from a trusted folder with the [safe invocation](README.md#install).
- Changing file selection, matching, output or the HTML report? Read [src/AGENTS.md](src/AGENTS.md).
- Tracking open code work? Add, move and close rows in Developer HQ's [Work](https://app.notion.com/p/433543c145f081b8a815cdcc7bedc3d9) tracker in Notion as sudxhome's [sudx-notion](https://github.com/sudx-io/sudxhome/blob/main/.agents/skills/sudx-notion/SKILL.md#a-work-row) skill says. For status and decisions, follow [sudxhome’s ownership guide](https://github.com/sudx-io/sudxhome/blob/main/AGENTS.md#information-ownership).
- Changing the automated review rules below? Edit [their source](https://github.com/proxynico/nicoreview/tree/main/rules).

## Working rules

### For agents

Run `nicoslop like <file>:<from>-<to>` on new code in its file. Include imports when checking a draft. Before review, run `nicoslop --base origin/<base branch>` and read [the result](README.md#reading-results).

Work on the copies the change touches. Read every place listed. Merge identical copies first, then parameterize the differences in nearly identical ones. Put the shared code where every caller can use it. For a partly edited group, apply the fix to each affected copy or merge them. Merge loosely similar copies only when sharing makes the code simpler.

Run the affected project’s checks and repeat the scan. Moving, splitting or renaming code just to silence a match leaves it unresolved. Record why a copy stays in the pull request or, on a direct push, the commit message.

## Validate

| What to check | How it is checked |
| --- | --- |
| Types and the change check, before each commit | Run `fleet offload bun run check` on Nico’s fleet or `bun run check` in a standalone checkout. This checks, lints and builds the Blood package and tests the built command. |
| A change to detection or output | Follow the [scanner checks](src/AGENTS.md#checking-a-change). The typecheck cannot establish which copies are found. |

## Environment

The command is a native Blood executable that calls Git. Bun runs the development checks and links the executable. CI verifies a specific Blood release by checksum because the pre-alpha compiler makes incompatible changes. When upgrading, retest the parser against the previous build. It needs no environment file or credentials. There is no hosted deployment, Preview or production gate. Leave the GitHub hosting topic empty because each machine runs its own copy.

## Publish

On the final commit, use `sudxcontrol lane` as described in [sudxhome’s merge procedure](https://github.com/sudx-io/sudxhome/blob/main/approvals.md). To verify an update on a machine, run its installed command after its linked checkout pulls `main` and runs `bun install` to build the executable and `bun link` to refresh its target.

When refreshing Nico’s shared copy report, upload the result as `nicoslop-copies.html` to preserve the existing link.

## Code Review Rules

Rules for the automated reviewer, Codex. Their source is `rules/` in `proxynico/nicoreview`, whose rules sync writes this section. When a task covers changing them, edit them there rather than here, so every repo stays in step.

Flag only problems that would give a user a wrong answer, lose or corrupt data, reach the wrong environment, leak a secret, let someone read or change data they shouldn't, let a broken change look healthy, or leave code copied as Flag 12 describes. For each finding, show the input or path in this PR that triggers it.

### Flag

1. **Missing data shown as real.** Code that turns missing, unavailable, or partial data into a zero, a total, "complete", or a success, or that writes from input it knows is incomplete. The safe path is to keep the value unknown, show it as missing, or stop.
2. **Wrong database or environment.** A script, command, CI step, or setup instruction that can write to production by default, takes its target from an environment file the operator didn't choose, or gets past a production check or approval. A development-only script with a working guard is fine.
3. **Writes that repeat, half-finish, or race.** A write that a retry or second run would duplicate, related writes that must land together but are split, or concurrent runs that can overwrite newer data. The fix is an idempotency key, one transaction or mutation, or a serialized job. A single attended run with a documented re-run is fine.
4. **Secret values exposed.** A secret that would be printed, logged, committed, put in a URL or command argument, or saved to a file others can read. Don't flag where a secret is stored, how strong it is, or how it rotates.
5. **Missing access checks.** A public function, page, API route, or feed that reads or writes data without the access check the rest of the repo uses for the same kind of call, or with a weaker one, such as a shared read password where the rest of the repo requires a named sign-in or permission for that data. Where the repo's other public ones of the same kind carry no check, a new one serving the same kind of data needs none. Internal functions that only the backend or an admin command line can call need none; check what calls them instead.
6. **Checks that pass without checking.** A test, verifier, release check, or script that reports success, exits 0, or says "ready" when it couldn't read what it checks, and an assertion that can never fail.
7. **Errors hidden or mislabeled.** A catch that hides a failure, an error reported as a different cause, and a rejected promise nobody handles.
8. **Week, date, and year mistakes.** ISO week and year errors (week 53, weeks keyed without the year, the year-end crossover), Hong Kong versus UTC day boundaries, and day/month order in parsed dates.
9. **Numbers that disagree on screen.** A total that doesn't equal its parts, the same figure rounded two ways, a label that shows a different number from the one saved, or a sum across groups that don't match.
10. **Shared feed changes.** A change to a published field, ID format, or feed shape that doesn't update its readers, the schema version, or the contract doc. Internal renames are fine.
11. **Docs and agent instructions.** In docs, skills, plans, and AGENTS.md, flag only an instruction that would write to production without approval, expose a secret, delete data, run a command that fails, or let agents merge, spend, delete or send more without Nico.
12. **Copied code.** A copy of five or more lines that this PR creates, of code the repo already has or of another stretch the PR adds, where one shared piece would do; and a fix this PR makes to one copy that the copies it leaves alone need too. Name every copy, and give the merge or the missing edit as the fix. Tests, generated code, code in another repository, and screens that differ only in their text can stay copied.

### Do not flag

Formatting and lint belong to CI.

1. Splitting or refactoring: large functions or modules, extracting helpers, renames. Copied code is Flag 12, not a refactor.
2. Doc wording: consistency between docs, dates, provenance, scoping a claim, headings, glossary terms, examples.
3. Plans, history, learnings, research notes, and changelogs. They are records; an executed plan can't be changed.
4. Code this PR didn't change, or moved unchanged, except a copy of code this PR edits (Flag 12). Mention it once as a follow-up at most.
5. Cases that can't happen given the callers and today's data. If you can't name a path that reaches the case, don't raise it.
6. Anything the repo's AGENTS.md or SPEC.md already decides.
7. CI and workflow hardening beyond the repo's standard, such as pinning action versions or workflow permissions.
8. Performance at today's data size (a few hundred rows, a handful of users), unless it can hit a hard limit such as a Convex read cap or a timeout.
9. Type tidiness, such as narrowing `any` or `unknown` or adding shared types, when no wrong value can get through.
10. New or stronger tests outside money and rate math, feeds other apps read, sign-in and access, and data imports and writes. Never ask for tests of wording, layout, styling, docs, or tooling.
11. UI polish such as hover, focus rings, plurals, and transitions, unless it hides data or blocks a task.
12. Formatting and lint, such as markdown language tags, unique headings, or trailing commas.
13. The leak-scan step's commit range (the commits the event adds) and its handling of merge commits, while they match the rules for SUDx projects in `sudx-io/sudxhome`'s repo-rules.md. Do flag a change that makes the step scan fewer commits, skip merge-commit diffs, or pass without scanning.
