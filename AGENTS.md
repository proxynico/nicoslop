# nicoslop

Finds copied code in a git repository's TypeScript and JavaScript. `nicoslop` lists the copies the current change adds, each with the existing code it repeats, so an agent can reuse or merge it before review. `nicoslop repo` lists the worst copy groups in a whole repository, for reading.

## Stack and commands

- Bun and TypeScript with `strict: true`. One dependency, `typescript` 6, for its parser: TypeScript 7 no longer ships the JavaScript compiler API.
- `bun link` in this folder puts `nicoslop` on the PATH; run it from inside any repository.
- Validate with `bun run check` (typecheck) before every commit. Prove a change to detection by running `nicoslop repo` on drift-lp and core and reading a sample of the groups it adds or loses in the code itself.

## How it matches

- Every list in the syntax tree, such as statements, class members, object properties, array elements, and JSX children, is cut into windows of at least 60 tokens; imports and re-exports split a list.
- Two windows match when their tokens match after local names (parameters and variables declared inside functions) and values (strings, numbers, regular expressions) are replaced by placeholders. Property names, object keys, JSX tags, types, imports, and top-level names stay fixed, because changing them changes what the code calls or produces. A shorthand key such as `{ rateRows }` is a key, so renaming it is not a renamed copy.
- On-screen JSX text and JSX attribute strings stay fixed, because two screens that differ only in labels or classes are not copies.
- Overlapping matching windows join into one stretch per copy, and a group whose every copy a bigger group already covers by at least half is dropped. A group is reported when it spans at least 5 lines.
- An exact copy matches token for token; a renamed copy matches only after placeholders.

## Scope

- Files come from `git ls-files` plus untracked files that `.gitignore` allows. Declaration files, minified files, `_generated/` and `node_modules/` folders, files over 1 MB, and files with a generated-code banner in their first 1,000 characters are skipped.
- Tests are skipped (`*.test.*`, `*.spec.*`, `test/`, `tests/`, `__tests__/`, `e2e/`): repeated test cases are deliberate and drowned out every real copy.
- Diff mode compares the working tree, uncommitted and untracked files included, with its merge base on `--base`, by default the remote's default branch (`origin/HEAD`), then `main`. It reports a group when any copy touches an added line.

## Environment and deployment

No credentials, no environment variables, no deployment target, no Preview. Production gates: none; this is a local tool.
