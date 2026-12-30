# Review a change

An optional reader for nicoslop. Nothing installs or runs automatically. The native command, its JSON interface and `nicoslop page` still work independently.

Build the [original](../README.md#install) with `bun run build`. From this trusted checkout, try a disposable shipping example with `bun review/demo.ts harbor.html`. Open that file offline. It includes an invented project, native results, and fees computed from the two fixed example functions. The sample controls and saved comparisons between commands are specific to that example.

For real work, run the reader from this trusted directory. Each invocation inspects one scope. Use a new output name each time. As with the native command, prefix a directory named like an option with `./`, for example `page ./-h`. For paths containing control characters use `--json` to recover the actual text.

```sh
bun review/run.ts -C /path/to/project --base origin/main
bun review/run.ts -C /path/to/project --base origin/main --out change.html
bun review/run.ts -C /path/to/project like src/order.ts:10-40
bun review/run.ts -C /path/to/project repo --limit 50 --out tree.html
bun review/run.ts page /path/to/project /path/to/another --out committed.html
```

- Omitting `--out` prints the comparison in the terminal. The HTML option captures the native result too and checks for changes during capture. Keep the checkout still. The default change base, file selection, match categories, line ranges and limits come from the native program. Use `like -` for standard input. Without `--out`, `--json` passes straight through to the native command.
- The change and draft checks exit 1 for actionable findings, even when the file was written. Exit 2 means the result is unknown. Exit 0 can include advice, no eligible files or a draft too short to check. A successful working-tree inventory or committed report exits 0.
- **Treat output like source.** Terminal output can include differing lines. Local HTML contains matched ranges and may include a draft. Keep both out of shared logs and public locations. The reader never runs project code. An optional note lives only in the open tab. Copying it puts text on the clipboard. No edits, approvals or messages result.
- The change check identifies edits to a set of previously matching places. Review shows the current lines at those addresses. It compares literal rows when lengths agree. The terminal quotes up to six differing lines per place. The reader opens the source ranges when more than three lines differ. A difference can predate this edit. A match says nothing about whether the business rules agree. Check callers before acting.
- When every place was edited, the partial-edit check is silent even if the edits disagree. Use the working-tree inventory to compare the resulting copies and a test to check their behavior. On real scans, **Update** records an intention. A line can contain unrelated code, so the note never proposes a replacement line from another file.
- Fetch each project yourself before asking for a committed report. `page` keeps the original limit of twenty preview lines per place and the original commit links, where available. Its comparison reads the generated page and depends on its markup. Original remains available if the reader cannot interpret a snapshot.

`bun run check` builds the native program and runs both suites. To repeat the browser check, open the sample on a phone-sized screen and desktop. Compare six and eight days in the change and committed snapshots. Draft opposite decisions for air and sea, undo one, switch groups, compare the note with the rows and reload to discard it. Try a short draft and an invalid base separately.

On disposable data, put different statements after the closing braces of two otherwise identical functions, on the same lines as the braces. Edit one function, propose updating the other and verify the note never proposes copying those statements. Then run `like air.ts` from an ignored subfolder containing a draft with the same name and line numbers as the root file. In Original, verify that **Yours** and **Existing** open different excerpts. In a combined committed report, include a project with Windows line endings. Both projects should remain readable.

Remove `review/` and the Review section of [DESIGN.md](../DESIGN.md) to retire the experiment. Previously generated local files remain readable.
