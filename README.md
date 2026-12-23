<p align="center">
  <img src="assets/nicoslop-icon.svg" width="96" height="96" alt="nicoslop icon: two code cards with the same orange line on both">
</p>

<h1 align="center">nicoslop</h1>

<p align="center"><b>Finds copied TypeScript and JavaScript code.</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="Platform: macOS and Linux"></a>
  <a href="https://blood-lang.org"><img src="https://img.shields.io/badge/written%20in-Blood-red" alt="Written in Blood"></a>
</p>


AI coding agents sometimes write a helper that already exists, or fix one copy and leave its twin behind. nicoslop points to the matching lines so the author can reuse the code or finish the fix.

In [setlist](https://github.com/proxynico/setlist/blob/331f00a0d1eabcebbf0c7227c3c9d445b41f2d7f/src/engines/native.ts#L467-L503), the two ranges below contain nearly identical code.

```console
$ nicoslop repo --limit 1
nicoslop: 4 copy groups in 27 files (0 identical, 1 nearly identical, 3 loosely similar); worst 1:

1. nearly identical copy, 18 lines, 2 places
   src/engines/native.ts:467-484
   src/engines/native.ts:488-503
```

## Install

The native executable needs Git. To build it from source, install [Blood](https://github.com/anomalyco/blood/releases/tag/v0.0.20) and Clang (Xcode Command Line Tools on Apple Silicon, Clang 16 or newer on Linux). The release build has been tested with Blood 0.0.20. With [Bun](https://bun.sh) you can build and link it in one checkout.

```sh
git clone https://github.com/proxynico/nicoslop.git
cd nicoslop
bun install
bun link
```

If you linked an older version, run `bun link` again after rebuilding so the command points to the new executable. Without Bun, run `blood build --release -o dist/nicoslop` and put the resulting executable on your PATH.

Use `-C <checkout>` first to inspect another directory. A source link that leads outside the checkout stops the scan.

## Use it

| Command | What you get |
| --- | --- |
| `nicoslop` | Copies the current change adds and groups it edits in only some places. The comparison includes uncommitted work and eligible untracked files. Use `--base <ref>` to choose the branch you compare with. |
| `nicoslop like <file>:<from>-<to>` | Other code in the working tree that repeats those lines. You can also check a whole file, which includes copies inside it, a draft outside the repository or standard input (`-`). |
| `nicoslop repo` | Ranked copy groups in the working tree. Use `--limit <n>` for a longer list. |
| `nicoslop page [<repo>...]` | An HTML report for people to browse. Fetch each repository first. The report uses the locally resolved default branch and links to that commit when the origin is on GitHub. The default file is `nicoslop/nicoslop-copies.html` under the system temporary directory. Choose another with `--out <file>`. |

The scanner skips tests, declaration files and generated code. It looks for stretches of code, so a short snippet can be too small to compare.

nicoslop saves each file's scan under the system temporary directory and reuses it only while the file's text is the same. You can delete the saved scans at any time.

### Reading results

Identical copies match as written, ignoring formatting and comments. Nearly identical copies can differ in local names or values. Loosely similar copies share at least half their names, values and text in order. A loose match is a suggestion for the person reading the code.

The change check and `like` exit 1 for an actionable finding, including a partly edited group in the change check. Exit 2 means the command failed and the result is unknown. Exit 0 can include loose matches. In `like`, “too small to compare” also exits 0 and means the input was insufficient. A successful `repo` or `page` run exits 0 even when it lists copies.

Scripts can add `--json` to the change check, `like` or `repo`. The change check separates added copies (`added`), partly edited groups (`partial`) and loose matches (`loose`). For `like`, inspect `tooSmall` as well as `matches`.

## Changing nicoslop

Contributors change the scanner and its output in [src/](src/). Authors and reviewers read the terminal output. Scripts read JSON. The command writes the HTML report for people inspecting copies. Change the [command](src/cli.blood) for terminal or JSON output and the [renderer](src/page.blood) for the HTML page.

Maintainers write this README for people installing the tool. [AGENTS.md](AGENTS.md) guides agents acting on findings and points contributors to the checks for a change. The automated review section comes from [nicoreview](https://github.com/proxynico/nicoreview/tree/main/rules).

## License

[MIT](LICENSE)
