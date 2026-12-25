# Scanner changes

[git.blood](git.blood) selects files and maps edits between revisions. [parse.blood](parse.blood) turns a file into tokens and whole items for comparison, and [bindings.blood](bindings.blood) scopes its names.

The parser follows TypeScript 6.0.3's own scanner and parser, including how they recover from broken code, because `like` reads unfinished drafts. [lex.blood](lex.blood) reads one token when the grammar asks for it, using TypeScript's own list of name characters in [names.blood](names.blood). [syntax.blood](syntax.blood) builds the tree and recovers from errors, and [types.blood](types.blood), [expressions.blood](expressions.blood) and [statements.blood](statements.blood) hold the grammar. When code is misread, find the TypeScript function for that syntax and match it. Guessing a token's meaning from its neighbours is what the previous parser got wrong.

[saved.blood](saved.blood) saves scans by file type and exact text, and reuses them across branches. Bump `SCAN_VERSION` when parsing or serialization changes.

[clusters.blood](clusters.blood) groups identical and nearly identical code. [similar.blood](similar.blood) finds loose matches. Preserve names that change what code calls or displays, including imports, property keys, JSX tags and on-screen text. Keep approximate matches advisory. Every place in a loose group must match every other place. Word numbers, candidate order and the tie rule decide which matches win, so work spread over cores must come back in scan order. One test pins a full report by its digest. Update the digest only when you meant to change what counts as a copy.

[cli.blood](cli.blood) owns text, JSON and exit codes. Count and label the places the reader can actually see. For external drafts, measure the requested lines against the draft’s own code. The wrapper added for parsing contributes no evidence of a copy.

[page.blood](page.blood) renders the committed files passed by the command. A GitHub link must use the same revision and lines as the displayed copy.

## Checking a change

From a trusted directory, run each version with `<version-checkout>/dist/nicoslop` on the same input (use `bun <version-checkout>/src/cli.ts` for the old TypeScript version). The linked `nicoslop` command always uses the checkout it was installed from. For a bug fix, make the smallest Git example that exposes the wrong answer and check its nearest valid case. Inspect the affected command’s output, line ranges and exit status. Run the new version twice, because the second run answers from saved scans. If JSON changes, check the fields a script receives.

Add a scanner test as a case in [change.test.ts](../tests/change.test.ts), which runs the built command. `bun run check` doesn't run Blood `test` blocks, because they compile the whole scanner a second time.

For a parser change, compare the tokens, items and local names with the TypeScript version (`ae96939`) over real files, TypeScript's own test files and random fragments of both. Include unusual names, `\u` escapes and `await` used as a name in valid code: in types, parameters, defaults, methods and nested functions. TypeScript can keep statements from its first reading of a broken file that uses top-level `await`, which reports code as a copy of itself. It can also crash or hang on a broken file. It misreads a name with two `\u{…}` escapes, lists the default in `<T extends await = 1>` twice, and after an expression such as `(a, 1)` can take `await (x)` in a parameter's decorator for a call. All are right here. Code nested about 8,000 levels deep crashes this parser, but TypeScript fails sooner.

For a detection change, pass `-C <target> repo --limit <n> --json` to each version for the same Drift LP and Core checkouts. Check whether `worst` contains all `groups` before comparing them. Read a sample of added and lost groups in the source, including doubtful matches. Record what improved, what got worse, and any input you could not check.
