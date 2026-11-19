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

## Stack and commands

- Bun and TypeScript with `strict: true`. One dependency, `typescript` 6, for its parser: TypeScript 7 no longer ships the JavaScript compiler API.
- `bun link` in this folder puts `nicoslop` on the PATH; run it from inside any repository. To scan code you don't trust, such as a pull request's checkout, start it in a trusted folder and pass `-C <checkout>` first: Bun reads `bunfig.toml` and `.env` from the folder it starts in, and either could run the checkout's code.
- Validate with `bun run check` (typecheck) before every commit. Prove a change to detection by running `nicoslop repo` on drift-lp and core and reading a sample of the groups it adds or loses in the code itself.
- CI's `check` job runs a secret scan and `bun run check` on every pull request and push to `main`, and is required to merge. Pull requests merge by sudxhome's [merging.md](https://github.com/sudx-io/sudxhome/blob/main/merging.md).
- Issues and milestones live in Linear, in the [nicoslop project](https://linear.app/sudx/project/nicoslop-cbfd5ede2f8b) of the SUDx team, never in GitHub issues. Read and file them through Linear's API with the [shared Linear key](https://github.com/sudx-io/sudxhome/blob/main/secrets.md), and put the issue ID in the branch name and pull request title. Project status and Nico's decisions stay in the Notion project record.

## How it matches

- Every list in the syntax tree, such as statements, class members, object properties, array elements, and JSX children, is cut into windows of at least 60 tokens; imports and re-exports split a list. A window with no names or keywords is plain data, such as a table of strings, and is skipped.
- Two windows match when their tokens match after local names (parameters and variables declared inside functions) and values (strings, numbers, regular expressions) are replaced by placeholders. Property names, object keys, JSX tags, types, imports, and top-level names stay fixed, because changing them changes what the code calls or produces. A shorthand key such as `{ rateRows }` is a key, so renaming it is not a renamed copy.
- On-screen JSX text and JSX attribute strings stay fixed, because two screens that differ only in labels or classes are not copies.
- Overlapping matching windows join into one stretch per copy, and a group whose every copy a bigger group already covers by at least half is dropped. A group is reported when it spans at least 5 lines.
- An exact copy matches token for token; a renamed copy matches only after placeholders.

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
