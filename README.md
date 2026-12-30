<div align="center">

<img src="assets/app-icon.svg" alt="" width="88" height="88">

# DevLite

**The code editor that leaves your Mac's memory to your work.**

Editor, terminal, Git, databases, API testing and Claude in one small app.

<a href="https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg"><img src="assets/download-mac.svg" alt="Download DevLite for Mac" width="260" height="56"></a>

For Macs with Apple silicon (M1 or newer), macOS 12 or later

## Install

| 1. Download | 2. Drag | 3. Open |
|:--:|:--:|:--:|
| [**DevLite.dmg**](https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg)<br>about 9 MB | Open the file and drag **DevLite**<br>to **Applications** | Open **DevLite** from<br>Applications |

**If macOS blocks it:** close the message, go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.

<sub>DevLite has no Apple Developer ID yet, so macOS asks. The download is <a href="https://github.com/Ronak-25/devlight/actions/workflows/release.yml">built by GitHub</a> from this code.</sub>

[What it does](#your-whole-day-in-one-window) · [Shortcuts](#shortcuts-to-start-with) · [Guide](docs/GUIDE.md) · [What's new](https://github.com/Ronak-25/devlight/releases/latest)

<img src="assets/screens/hero-dark.jpg" alt="DevLite with a TypeScript file open, and a terminal below that suggests Git commands">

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

<img src="assets/screens/diagram.jpg" alt="An ER diagram of a shop database with the orders table selected, and the tables connected to it highlighted">

### Excel files, without Excel

Open `.xlsx` files with their colours, merged cells and number formats. Filter, search, and select cells to see their sum and average.

<img src="assets/screens/excel.jpg" alt="An Excel workbook with six selected amounts and their sum">

## Everything else you reach for

| For | You get |
|---|---|
| **Editing** | More than 50 languages, split view, folding, bookmarks, saved versions of every file, light and dark themes |
| **Code smarts** | Completion, go to definition, references, rename and quick fixes from the language servers you have installed |
| **Terminal** | Your own shell, in tabs or side by side, with command suggestions as you type |
| **Claude** | Claude Code in its own tab, a chat beside your code, and <kbd>⌘</kbd> <kbd>K</kbd> to edit what you select |
| **Databases** | PostgreSQL, MySQL, SQLite and MongoDB: tables, query history and CSV export, with passwords kept in the macOS Keychain |
| **API testing** | Send requests and read the answers, without another app |
| **Markdown** | Paste a screenshot, export to PDF, open `.md` files from Finder |
| **Small tools** | Free a busy port, compare `.env` files, read a JWT, format JSON, without a website |
| **Tests** | Run one test or a whole file: Vitest, Jest, node:test, pytest, Cargo and Go |
| **Debugging** | Breakpoints and stepping for Node, Python, Rust, C, C++ and Swift |

## Shortcuts to start with

| Keys | What it does |
|---|---|
| <kbd>⌘</kbd> <kbd>P</kbd> | Go to a file |
| <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>P</kbd> | Run any command |
| <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>F</kbd> | Search in all files |
| <kbd>⌃</kbd> <kbd>`</kbd> | Open the terminal |
| <kbd>⌃</kbd> <kbd>⇧</kbd> <kbd>G</kbd> | Source Control |
| <kbd>⌘</kbd> <kbd>K</kbd> | Edit the selection with Claude |

All of them, with a search box, are in **Settings → Keyboard Shortcuts**. Click one to change it.

## Ready to try it?

[**Download DevLite for Mac**](https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg), then follow the [three steps](#install) at the top. DevLite tells you when a newer version is ready.

Something not working, or an idea? [Tell us](https://github.com/Ronak-25/devlight/issues/new).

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
