# Phase 10 — Testing and production builds

Machine: MacBook Air M1, macOS (Darwin 27), rustc 1.100.1, Node 22.22.2. Date: 2026-12-21.
Decisions: [ADR 0010](../adr/0010-phase-10-testing-builds.md).

## Tests (all green)

| Check | Result |
|---|---|
| `npm run typecheck` (app, build config, e2e tests) | clean |
| `npm test` (Vitest) | 174 passed, 2 skipped |
| `npm run test:e2e` (Playwright, WebKit) | **10 passed** |
| `cargo test` | **113 passed** (109 before + 4 new); 11 live tests ignored by default |
| `cargo clippy --all-targets -- -D warnings` | no warnings |
| Process readers, cross-compiled (`clippy -D warnings`) | `x86_64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`, `aarch64-apple-darwin`: clean |

The e2e suite would have caught the terminal bug fixed in this phase. With the fix switched
off, "opens a terminal" fails with `TypeError: Attempted to assign to readonly property`, the
same error as in the app; with the fix it passes.
The same holds for C# highlighting ("highlights C#"), the second fix of this kind (ADR 0010).

## Artifacts (macOS, built here)

| Artifact | Size | Signature |
|---|---|---|
| `DevLite.app` | 10.67 MiB | ad-hoc (no Developer ID) |
| `DevLite_0.1.0_aarch64.dmg` | 5.23 MiB | ad-hoc |
| Release binary (`db` feature) | 10.61 MiB (11,121,792 bytes) | — |

- The `.dmg` mounts and contains `DevLite.app` and an Applications link.
- `spctl` rejects the app, as expected for an app without a Developer ID. A signed and
  notarized `.dmg` needs the company's Apple Developer ID certificate and notarization
  credentials. The CI workflow uses them as soon as they are added as repository secrets.
- The binary grew by 0.08 MiB since Phase 8 (10.53 → 10.61 MiB). The frontend is embedded in
  the binary, and Phase 9 added the Resources panel and the workload chunk.

## Windows and Linux

- `.github/workflows/ci.yml` builds:
  - Windows: NSIS `.exe` and `.msi`;
  - Linux: `.deb`, `.AppImage` and `.rpm`;
  - macOS: `.app` and `.dmg`.
  It runs every test on all three systems first.
- **It has not run yet**, because the project is not in a Git repository. These builds are
  therefore not verified. See ADR 0010.

## Not done in this phase

- **Signed and notarized macOS `.dmg`:** needs the company's credentials. The workflow is ready
  for them.
- **Windows code signing:** no certificate. Unsigned installers trigger SmartScreen warnings.
- **Running on Windows and Linux:** waits for the first CI run on a pushed repository.
