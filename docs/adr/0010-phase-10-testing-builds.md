# ADR 0010 — Phase 10: Testing and production builds

## End-to-end tests: Playwright + WebKit against the real frontend

- **Tauri's WebDriver (`tauri-driver`) does not support macOS**, because WKWebView has no
  driver, and macOS is the primary target. So the end-to-end tests drive the real, built
  frontend in Playwright's WebKit (the macOS app's engine, and WebKitGTK's on Linux), with the
  backend replaced by `e2e/harness.ts` (Tauri's `mockIPC`).
- `e2e/smoke.spec.ts` covers:
  - booting to the welcome screen (and the editor chunk not loading);
  - opening a folder and a highlighted file;
  - edit and save;
  - quick open;
  - the unsaved-changes prompt on close;
  - split view;
  - Markdown preview;
  - the Resources panel and its stop action;
  - opening a terminal;
  - C# highlighting (a grammar that broke under the frozen prototype).
- After every test it checks that no page error was logged and that every backend command the
  UI used is mocked. So a new command that is not mocked fails the suite instead of being
  silently skipped.
- **The harness freezes `Object.prototype`, like Tauri's `freezePrototype: true`.** Without that,
  the tests passed while the real app could not open a terminal (next section).
- The Rust side is covered by `cargo test` (113 tests) and the live tests against real servers,
  databases and the running app, as before.
- Run with `npm run test:e2e` (after `npx playwright install webkit`).

## Bug found and fixed: terminals did not open in the app

- Found by the Phase 9 terminal workload: in the release build, creating a terminal failed with
  `TypeError: Attempted to assign to readonly property` while the xterm chunk loaded.
- Cause: xterm.js 6.0.0 assigns `toString` on a plain object (`o.toString=s`). The app runs with
  `freezePrototype: true`, so the inherited `Object.prototype.toString` is read-only, and
  assigning it throws in strict-mode module code.
- Unit tests did not catch it, because jsdom does not freeze prototypes. The earlier phases
  verified the PTY backend and the frontend logic separately.
- **Fix:** a Vite plugin (`frozenPrototypeFixes` in `vite.config.ts`, table
  `FROZEN_PROTOTYPE_PATCHES`) rewrites that single assignment to `Object.defineProperty`, which is
  allowed on a frozen prototype chain.
  - The build fails if the code is not found exactly once, so an xterm upgrade gets reviewed.
  - `freezePrototype` stays on: it is a security hardening, and turning it off would hide this
    whole class of bug again.
- The e2e test "opens a terminal" fails without the fix and passes with it.

## Bug found and fixed: C# files had no highlighting in the app

- Found by the Phase 9 language workload: `sample.cs` reported highlighting `failed` in all three
  runs, and the status bar showed "C# (failed to load)" with
  `Could not load C# support: Attempted to assign to readonly property`.
- Cause: the same class of bug. C# uses `@codemirror/legacy-modes/mode/clike`, whose `words()`
  helper builds keyword sets with `obj[word] = true`. The Kotlin and Ceylon sets in that module
  contain `constructor`, an inherited read-only name, so the whole module threw while loading.
- Scope: C# is the only DevLite language that uses `clike`. A scan of every legacy mode under a
  frozen prototype found the same flaw in `mllike`, `pascal` and the legacy `sql` mode, which
  DevLite does not use (SQL uses `@codemirror/lang-sql`).
- **Fix:** a second entry in `FROZEN_PROTOTYPE_PATCHES` makes that loop use `Object.defineProperty`
  (still enumerable, so `propertyIsEnumerable` keyword lookups behave the same).
  - Checked by tokenizing a C# sample with the original module (prototype not frozen) and the
    patched one (prototype frozen) for C#, Java, Kotlin, C, C++, Scala and Dart: the same 810
    tokens and styles.
  - The e2e test "highlights C#" fails without the fix (the error above) and passes with it.
- Adding a language that uses one of the other flawed legacy modes needs a patch entry too; the
  e2e harness's frozen prototype will show it.

## Process figures on Windows and Linux

See ADR 0009, "Other platforms".

## CI and installers (`.github/workflows/ci.yml`)

- **`test`** runs on macOS 14 (arm64), Windows and Ubuntu 22.04: typecheck, Vitest,
  `cargo test`, `cargo clippy -D warnings`, and the e2e tests in WebKit.
- **`build`** runs after `test` passes:
  - macOS: `.app` + `.dmg`;
  - Windows: NSIS `.exe` + `.msi`;
  - Linux: `.deb`, `.AppImage` and `.rpm`.
  The installers are uploaded as workflow artifacts.
- **Signing.** The macOS build signs and notarizes only when the `APPLE_*` secrets exist (listed
  at the top of the workflow); otherwise it builds unsigned. Windows Authenticode signing is not
  configured (no certificate yet). Windows SmartScreen will warn on unsigned installers.
- **Not run yet.** The project is not in a Git repository, so the workflow has never run.
  - Windows and Linux have never been built. Expect to fix platform issues on the first run.
  - Only the process readers were compile-checked for those targets; the full crate needs each
    platform's C toolchain.

## Decisions still open (owner: the company)

- **Bundle id** (`com.devlite.editor`). Decide before the first signed release. It names:
  - the app data folder (recent projects, saved database connections);
  - the keychain service of the database passwords (`SERVICE` in `database/secrets.rs`).
  Changing it later leaves existing users' data and saved passwords behind.
- **License:** `docs/ARCHITECTURE.md` §13.
- **Signing identities:** Apple Developer ID certificate and notarization credentials; a
  Windows code-signing certificate if Windows builds are distributed.
