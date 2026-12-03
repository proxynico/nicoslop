<p align="center">
  <img src="assets/nicoslop-icon.svg" width="96" height="96" alt="nicoslop icon: two code cards with the same orange line on both">
</p>

<h1 align="center">nicoslop</h1>

<p align="center"><b>Finds copied code in TypeScript and JavaScript, so AI agents reuse it instead of writing it again.</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="Platform: macOS and Linux"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runs%20on-Bun-lightgrey" alt="Runs on Bun"></a>
</p>

AI coding agents write the same code twice. They add a helper that already exists three files away, or fix a bug in one copy and leave the other copies alone. nicoslop finds those copies in a git repository's TypeScript and JavaScript, so the agent reuses or merges them before review.

```console
$ nicoslop repo --limit 1
nicoslop: 4 copy groups in 27 files (0 identical, 1 nearly identical, 3 loosely similar); worst 1:

1. nearly identical copy, 18 lines, 2 places
   src/engines/native.ts:467-484
   src/engines/native.ts:488-503
```

## Install

You need [Bun](https://bun.sh) and git.

```sh
git clone https://github.com/proxynico/nicoslop.git
cd nicoslop
bun install
bun link
```

`bun link` puts `nicoslop` on your `PATH`. Run it from inside any repository.

## Use it

| Command | What it shows |
| --- | --- |
| `nicoslop` | The copies the current change adds, and the copy groups it edits in only some places. It compares against the default branch, or the branch `--base <ref>` names |
| `nicoslop like <file>:<from>-<to>` | The code in the repository that those lines repeat. It also takes a whole file, a draft outside the repository, or `-` for code on stdin |
| `nicoslop repo` | The worst copy groups in the working tree |
| `nicoslop page` | One HTML page of every copy group on the default branch |

Add `--json` to `nicoslop`, `like` or `repo` for a script.

nicoslop sorts copies into three kinds:

- **Identical:** the same code.
- **Nearly identical:** the same code with different local names or values.
- **Loosely similar:** shares at least half its names, values and text in order. Merge one only when the merged code is simpler than the copies.

The change check and `like` exit with 1 when they find identical or nearly identical copies, and with 0 when they find none. Exit 2 means nicoslop couldn't run, so read it as no answer. nicoslop skips tests, generated files and declaration files.

To scan code you don't trust, such as a pull request's checkout, start nicoslop in a trusted folder and pass `-C <checkout>` first. Bun reads `bunfig.toml` and `.env` from the folder it starts in, and either file could run the checkout's code.

[AGENTS.md](AGENTS.md) holds the rules for agents that use nicoslop, how the matching works, and which files it scans.

## License

[MIT](LICENSE)
