<div align="center">

<img src="assets/app-icon.svg" alt="" width="104" height="104">

# DevLite

**The code editor that leaves your Mac's memory to your work.**

Editor, terminal, Git, databases, API testing and Claude in one small app.

<a href="https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg"><img src="assets/download-mac.svg" alt="Download DevLite for Mac" width="260" height="56"></a>

For Macs with Apple silicon (M1 or newer), macOS 12 or later

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screens/hero-dark.jpg">
  <img src="assets/screens/hero-light.jpg" alt="DevLite with a TypeScript file open, and a terminal below that suggests Git commands">
</picture>

</div>

## Small on purpose

| At rest | In memory | On disk |
|:--:|:--:|:--:|
| **0.0–0.4%** CPU | about **180 MB** | **18 MB** |

Measured on an Apple silicon Mac, with the web view it draws in counted too. Language servers start only when a file needs them, and project tabs you leave alone go to sleep and give their memory back.

## Your whole day in one window

### See exactly what changed

Changes side by side, down to the word. Stage or take over one block at a time, write the commit message with Claude, and find branches, stashes, history, the graph and pull requests next to it.

<img src="assets/screens/changes.jpg" alt="A changed file, before and after, side by side">

### Documents that read like documents

Markdown opens as a finished page, with diagrams, formulas and an outline. Click a table in an ER diagram and everything connected to it lights up.

<img src="assets/screens/diagram.jpg" alt="A Markdown file with an ER diagram of a shop database">

### Excel files, without Excel

Open `.xlsx` files with their colours, merged cells and number formats. Filter, search, and select cells to see their sum and average.

<img src="assets/screens/excel.jpg" alt="An Excel workbook with six selected amounts and their sum">

## Everything else you reach for

| | |
|---|---|
| **Editing** | More than 50 languages, split view, folding, bookmarks, saved versions of every file, light and dark themes |
| **Code smarts** | Completion, go to definition, references, rename and quick fixes from the language servers you have installed |
| **Terminal** | Your own shell, in tabs or side by side, with command suggestions as you type |
| **Claude** | Claude Code in its own tab, a chat beside your code, and <kbd>⌘</kbd> <kbd>K</kbd> to edit what you select |
| **Databases** | PostgreSQL, MySQL, SQLite and MongoDB, with passwords kept in the macOS Keychain |
| **API testing** | Send requests and read the answers, without another app |
| **Tests** | Run one test or a whole file: Vitest, Jest, node:test, pytest, Cargo and Go |
| **Debugging** | Breakpoints and stepping for Node, Python, Rust, C, C++ and Swift |

## Install

1. [Download DevLite.dmg](https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg), open it, and drag DevLite to Applications.
2. Open DevLite. If macOS blocks it, go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. DevLite is not signed with an Apple Developer ID yet, so macOS asks once.

DevLite tells you when a newer version is ready.

## Shortcuts to start with

| Keys | What it does |
|---|---|
| <kbd>⌘</kbd> <kbd>P</kbd> | Go to a file |
| <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>P</kbd> | Run any command |
| <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>F</kbd> | Search in all files |
| <kbd>⌃</kbd> <kbd>`</kbd> | Open the terminal |
| <kbd>⌃</kbd> <kbd>⇧</kbd> <kbd>G</kbd> | Source Control |
| <kbd>⌘</kbd> <kbd>K</kbd> | Edit the selection with Claude |

All of them, with a search box, are in **Settings → Keyboard Shortcuts**.

## Learn more

- [Using DevLite](docs/GUIDE.md): language servers, Git, databases, tasks and updates
- [Developing DevLite](docs/DEVELOPMENT.md): build it, test it, publish a version
- [Architecture](docs/ARCHITECTURE.md), [decisions](docs/adr/) and [measurements](docs/perf/)

Built with [Tauri](https://tauri.app), Rust, React and [CodeMirror](https://codemirror.net).

<details>
<summary>Build it yourself</summary>

```bash
git clone https://github.com/Ronak-25/devlight.git
cd devlight
npm install
npm run tauri dev
```

You need Rust, Node.js 20 or newer, and the Xcode Command Line Tools.

</details>
