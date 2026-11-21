# nicoslop

Finds copied code in a git repository's TypeScript and JavaScript.

- `nicoslop` checks the current change: the copies it adds, each with the existing code it repeats, and the copy groups it edits in only some places, each with the copies it left alone. An agent reuses, merges, or updates them before review.
- `nicoslop like <file>:<from>-<to>` lists the code in the repo that those lines repeat, so an agent reuses it instead of writing it again. It also takes a whole file, a draft outside the repo, or `-` for code on stdin.
- `nicoslop repo` lists the worst copy groups in the working tree, for reading.
- `nicoslop page <repo>...` writes one HTML page of every copy group on each repo's default branch, with the parts that differ between copies highlighted and each copy linked to its lines on GitHub.

The repo-wide list is for reading, not a backlog: copies get merged by the change that touches them.

## For agents

Agents in any repo use nicoslop this way.

- After writing a function or any stretch of code over a few lines, run `nicoslop like <file>:<from>-<to>` on it and reuse or merge what it lists. Check code in its file: a draft or stdin has to guess which names it doesn't declare are imports, so it can miss a copy or match one that calls something else. Include a draft's imports when you check it.
- Before review, run `nicoslop --base origin/<base branch>`. Reuse or merge each copy the change adds, and give each copy it left alone the same edit or merge the group. Keep a copy only for a reason you write in the pull request.
- Exit status 1 means copies to act on, 0 means none, and 2 means it could not run: read 2 as no answer, never as no copies. "Too small to compare" is also no answer. `--json` prints the same result for a script.
- Never rename, reformat, split or move code to get out of a match.

Fix copy groups in kind order: every identical copy first, then every nearly identical copy. For an identical group, keep one copy as the shared code; for a nearly identical group, extract one shared function that takes what differs as parameters. For each group:

1. Read every copy it lists before editing any of them.
2. Put the shared code in the most general module every caller can depend on.
3. Point every caller at the shared code and delete the old copies.
4. Run the tests, then re-run nicoslop. The group is fixed when nicoslop no longer lists it.

## Stack and commands

- Bun and TypeScript with `strict: true`. One dependency, `typescript` 6, for its parser: TypeScript 7 no longer ships the JavaScript compiler API.
- `bun link` in this folder puts `nicoslop` on the PATH; run it from inside any repository. To scan code you don't trust, such as a pull request's checkout, start it in a trusted folder and pass `-C <checkout>` first: Bun reads `bunfig.toml` and `.env` from the folder it starts in, and either could run the checkout's code.
- Validate with `bun run check` (typecheck) before every commit. Prove a change to detection by running `nicoslop repo` on drift-lp and core and reading a sample of the groups it adds or loses in the code itself.
- CI's `check` job runs a secret scan and `bun run check` on every pull request and push to `main`, and is required to merge. Pull requests merge by sudxhome's [merging.md](https://github.com/sudx-io/sudxhome/blob/main/merging.md).
- Issues and milestones live in Linear, in the [nicoslop project](https://linear.app/sudx/project/nicoslop-cbfd5ede2f8b) of the SUDx team, never in GitHub issues. Read and file them through Linear's API with the [shared Linear key](https://github.com/sudx-io/sudxhome/blob/main/secrets.md), and put the issue ID in the branch name and pull request title. Project status and Nico's decisions stay in the Notion project record.

## How it matches

- Every list in the syntax tree, such as statements, class members, object properties, array elements, and JSX children, is cut into windows of at least 60 tokens; imports and re-exports split a list. A window with no names or keywords is plain data, such as a table of strings, and is skipped.
- Two windows match when their tokens match after local names (parameters and variables declared inside functions) and values (strings, numbers, regular expressions) are replaced by placeholders. Property names, object keys, JSX tags, types, imports, and top-level names stay fixed, because changing them changes what the code calls or produces. A shorthand key such as `{ rateRows }` is a key, so renaming it does not make a nearly identical copy.
- On-screen JSX text and JSX attribute strings stay fixed, because two screens that differ only in labels or classes are not copies.
- Overlapping matching windows join into one stretch per copy, and a group whose every copy a bigger group already covers by at least half is dropped. A group is reported when it spans at least 5 lines.
- An identical copy matches token for token; a nearly identical copy matches only after placeholders.

## Scope

- Files come from `git ls-files` plus untracked files that `.gitignore` allows. Declaration files, minified files, `_generated/` and `node_modules/` folders, files over 1 MB, and files with a generated-code banner in their first 1,000 characters are skipped.
- Tests are skipped (`*.test.*`, `*.spec.*`, `test/`, `tests/`, `__tests__/`, `e2e/`): repeated test cases are deliberate and drowned out every real copy.
- The change check compares the working tree, uncommitted and untracked files included, with its merge base on `--base`, by default the remote's default branch (`origin/HEAD`), then the first of `origin/main`, `origin/master`, `main` and `master` that exists.
  - A copy is new when the change added at least half its lines; an edit inside an old copy is not a new copy.
  - Copy groups edited in only some places are found in the merge base's code, because an edited copy no longer matches the others. Untouched copies' lines are shifted to where they sit after the change.
- `like` compares against the working tree. Lines inside the repo are read in their own file. A draft is read three ways, as written, inside a function and inside an object literal, so a fragment of statements or properties still parses; each of those is read three more ways for the names it uses without declaring: none local, those more of the repo's files declare as a local than import, and every name any file declares as a local. Every match from the nine readings is kept, so neither an imported name nor a renamed local hides a copy. A range matches a copy only when the copy has code, not just a comment, on those lines. `like` keeps every copy group, even one a bigger group half covers, so a group that holds the lines asked about is never dropped for one that doesn't; it leaves out only a match an earlier one already holds exactly.
- The page reads each repo's committed default branch through `origin/HEAD`, never its working tree, so its GitHub links point at the exact lines. Run `git fetch` in each repo first, or the page shows a stale branch. It writes to `$TMPDIR/nicoslop/nicoslop-copies.html` unless `--out` says otherwise; upload it with Nico's file-upload under that same name, so its link stays the same.

## Environment and deployment

No credentials, no environment variables, no deployment target, no Preview. Production gates: none; this is a local tool. Each machine runs its own checkout through `bun link`, so a merge reaches a machine when its checkout pulls `main`.

## Code Review Rules

Rules for the automated reviewers, Codex and nicoreview. Their source is `rules/` in `proxynico/nicoreview`, and nicoreview's rules sync writes this section. When a task covers changing them, edit them there rather than here, so every repo stays in step.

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
11. **Docs and agent instructions.** In docs, skills, plans, and AGENTS.md, flag only an instruction that would write to production without approval, expose a secret, delete data, or run a command that fails.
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
13. The leak-scan step's commit range (the commits the event adds) and its handling of merge commits, while they match the standard for SUDx projects in `sudx-io/sudxhome`'s AGENTS.md. Do flag a change that makes the step scan fewer commits, skip merge-commit diffs, or pass without scanning.
