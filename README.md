# nicoslop

Finds copied code in a git repository's TypeScript and JavaScript, so an AI agent reuses or merges it instead of writing it again.

```sh
bun install && bun link   # puts nicoslop on your PATH
nicoslop                  # copies the current change adds, against the default branch
nicoslop like src/a.ts:10-40   # code in the repo those lines repeat
nicoslop repo             # the worst copy groups in the repo
nicoslop page             # one HTML page of every copy group
```

It reports three kinds: identical copies, nearly identical copies (same code with different local names or values), and loosely similar ones. The check exits 1 when it finds identical or nearly identical copies, 0 when it finds none, and 2 when it can't run.

[AGENTS.md](AGENTS.md) says how agents use it and how the matching works.
