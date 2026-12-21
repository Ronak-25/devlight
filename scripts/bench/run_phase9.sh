#!/usr/bin/env bash
# Runs every Phase 9 measurement (docs/perf/phase-9.md) and writes raw JSON.
#
#   python3 scripts/bench/make_phase9_fixtures.py /tmp/devlite-phase9
#   npx tauri build --bundles app
#   scripts/bench/run_phase9.sh /tmp/devlite-phase9 docs/perf/raw [TSLS]
#
# TSLS: optional absolute path to typescript-language-server for the "typing with a language
# server" run. It is written to DevLite's language_servers.json for that run only, then removed
# (an existing file is kept aside and restored).
#
# About an hour. Close Safari and other WebKit apps first, and keep the machine otherwise idle.
#
# ONLY="startup idle workloads lsp" (default: all four) picks groups; WORKLOADS="typing terminal"
# (default: all) picks workloads; VSCODE_STARTUP="project" runs only that startup series.
# Specs use dict(...), not {...}: bash 3.2 brace-expands {a, b} inside "$(...)" and splits it.
set -uo pipefail

FIX=${1:?fixtures folder}
OUT=${2:?output folder}
TSLS=${3:-}
RUNS=${RUNS:-3}
ONLY=${ONLY:-startup idle workloads lsp}
WORKLOADS=${WORKLOADS:-tabs typing languages terminal markdown git database}
VSCODE_STARTUP=${VSCODE_STARTUP:-empty project}
want() { case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac; }
cd "$(dirname "$0")/../.."
M=scripts/bench/measure.py
mkdir -p "$OUT"
failures=()

manifest() { python3 -c "import json,sys; m=json.load(open('$FIX/manifest.json')); print(eval(sys.argv[1]))" "$1"; }
run() { # name, command...
  local name=$1; shift
  echo "== $name ($(uptime | sed 's/.*load averages*: //'))" >&2
  if "$@" > "$OUT/$name.json.tmp" 2> >(tee -a "$OUT/phase-9-log.txt" >&2); then
    mv "$OUT/$name.json.tmp" "$OUT/$name.json"
  else
    # A failed run never becomes a result file: its output (and any older result) is set aside.
    failures+=("$name"); echo "   FAILED: $name" >&2
    [ -e "$OUT/$name.json" ] && mv "$OUT/$name.json" "$OUT/$name.stale.txt"
    mv "$OUT/$name.json.tmp" "$OUT/$name.failed.txt"
  fi
  sleep 3
}

PROJECT=$(manifest "m['project']")
TABS=()  # (macOS ships bash 3.2: no mapfile)
while IFS= read -r line; do TABS+=("$line"); done < <(manifest "'\n'.join(m['tabs'])")

# Startup: DevLite (5 launches each) and VS Code (5 launches each).
if want "$ONLY" startup; then
  if want "$VSCODE_STARTUP" empty; then
    run phase-9-startup python3 $M startup --runs 5
    run phase-9-startup-project python3 $M startup --runs 5 --open "$PROJECT"
    run phase-9-vscode-startup python3 $M vscode-startup --runs 5
  fi
  if want "$VSCODE_STARTUP" project; then
    run phase-9-vscode-startup-project python3 $M vscode-startup --runs 5 --launch "$PROJECT"
  fi
fi

# Idle memory and CPU (60 s settle, 30 s CPU window): empty window and the project open.
want "$ONLY" idle && for i in $(seq 1 "$RUNS"); do
  run phase-9-idle-welcome-$i python3 $M idle
  run phase-9-vscode-idle-empty-$i python3 $M vscode --launch none
  run phase-9-idle-project-$i python3 $M idle --open "$PROJECT"
  run phase-9-vscode-idle-project-$i python3 $M vscode --launch "$PROJECT"
  run phase-9-vscode-tabs10-$i python3 $M vscode --launch "$PROJECT" --files "${TABS[@]:0:10}"
  run phase-9-vscode-tabs30-$i python3 $M vscode --launch "$PROJECT" --files "${TABS[@]:0:30}"
done

# GUI workloads inside DevLite.
spec() { manifest "$1"; }
want "$ONLY" workloads && for i in $(seq 1 "$RUNS"); do
  want "$WORKLOADS" tabs && run phase-9-workload-tabs-$i python3 $M workload tabs --open "$PROJECT" \
    --spec "$(spec "json.dumps(dict(files=m['tabs']))")"
  want "$WORKLOADS" typing && run phase-9-workload-typing-$i python3 $M workload typing --open "$(spec "m['typing']['folder']")" \
    --spec "$(spec "json.dumps(dict(file=m['typing']['file'], plainFile=m['typing']['plainFile']))")"
  want "$WORKLOADS" languages && run phase-9-workload-languages-$i python3 $M workload languages --open "$(spec "m['languages']['folder']")" \
    --spec "$(spec "json.dumps(dict(files=m['languages']['files']))")"
  want "$WORKLOADS" terminal && run phase-9-workload-terminal-$i python3 $M workload terminal --open "$(spec "m['terminal']['folder']")" \
    --spec "$(spec "json.dumps(dict(bigFile=m['terminal']['bigFile'], bigFileBytes=m['terminal']['bigFileBytes'], terminals=5))")"
  want "$WORKLOADS" markdown && run phase-9-workload-markdown-$i python3 $M workload markdown --open "$(spec "m['markdown']['folder']")" \
    --spec "$(spec "json.dumps(dict(file=m['markdown']['file']))")"
  want "$WORKLOADS" git && run phase-9-workload-git-$i python3 $M workload git --open "$(spec "m['git']['folder']")"
  want "$WORKLOADS" database && run phase-9-workload-database-$i python3 $M workload database --open "$(spec "m['database']['folder']")" \
    --spec "$(spec "json.dumps(dict(sqlitePath=m['database']['sqlitePath'], rows=m['database']['rows']))")"
done

# Typing with a language server attached.
if [ -n "$TSLS" ] && want "$ONLY" lsp; then
  # The server needs TypeScript in the workspace, as a real project has it in node_modules.
  TYPING=$(spec "m['typing']['folder']")
  mkdir -p "$TYPING/node_modules"
  ln -sfn "$(cd "$(dirname "$TSLS")/../typescript" && pwd)" "$TYPING/node_modules/typescript"
  CFG="$HOME/Library/Application Support/com.devlite.editor/language_servers.json"
  [ -e "$CFG" ] && mv "$CFG" "$CFG.phase9-backup"
  printf '{ "typescript": { "command": "%s" } }\n' "$TSLS" > "$CFG"
  for i in $(seq 1 "$RUNS"); do
    run phase-9-workload-typing-lsp-$i python3 $M workload typing --open "$(spec "m['typing']['folder']")" \
      --spec "$(spec "json.dumps(dict(file=m['typing']['file'], lsp=True))")"
  done
  rm -f "$CFG"
  [ -e "$CFG.phase9-backup" ] && mv "$CFG.phase9-backup" "$CFG"
fi

if [ ${#failures[@]} -gt 0 ]; then
  echo "failed runs: ${failures[*]}" >&2
  exit 1
fi
echo "all runs finished" >&2
