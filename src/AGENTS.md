# Scanner changes

[git.blood](git.blood) selects files and maps edits between revisions. [lex.blood](lex.blood) reads tokens, [syntax.blood](syntax.blood) pairs delimiters, [bindings.blood](bindings.blood) scopes names and [parse.blood](parse.blood) identifies whole items for comparison. The parser only models syntax used for copy detection. It does not validate a program.

[saved.blood](saved.blood) saves scans by file type and exact text, and reuses them across branches. Bump `SCAN_VERSION` when parsing or serialization changes.

[clusters.blood](clusters.blood) groups identical and nearly identical code. [similar.blood](similar.blood) finds loose matches. Preserve names that change what code calls or displays, including imports, property keys, JSX tags and on-screen text. Keep approximate matches advisory. Every place in a loose group must match every other place.

[cli.blood](cli.blood) owns text, JSON and exit codes. Count and label the places the reader can actually see. For external drafts, measure the requested lines against the draft’s own code. The wrapper added for parsing contributes no evidence of a copy.

[page.blood](page.blood) renders the committed files passed by the command. A GitHub link must use the same revision and lines as the displayed copy.

## Checking a change

From a trusted directory, run each version with `<version-checkout>/dist/nicoslop` on the same input (use `bun <version-checkout>/src/cli.ts` for the old TypeScript version). The linked `nicoslop` command always uses the checkout it was installed from. For a bug fix, make the smallest Git example that exposes the wrong answer and check its nearest valid case. Inspect the affected command’s output, line ranges and exit status. Run the new version twice, because the second run answers from saved scans. If JSON changes, check the fields a script receives.

For a detection change, pass `-C <target> repo --limit <n> --json` to each version for the same Drift LP and Core checkouts. Check whether `worst` contains all `groups` before comparing them. Read a sample of added and lost groups in the source, including doubtful matches. Record what improved, what got worse, and any input you could not check.
