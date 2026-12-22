#!/usr/bin/env python3
"""DevLite benchmark helper (macOS). Standard library only.

  startup  Launch N times with DEVLITE_BENCH_EXIT=1 and report time to first paint.
  idle     Launch once, wait, then report memory (RSS + phys_footprint) and CPU
           for the app process plus the WebKit processes it spawned.
  vscode   Same idle measurement for an already-running VS Code ("Code" + "Code Helper*").
           With --launch FOLDER: starts a separate VS Code with a throwaway profile and an
           empty extensions folder, measures only that instance's process tree, then quits
           it (an already-running VS Code is not touched or counted).
  vscode-startup
           Startup of a separate VS Code (throwaway profile) N times, from VS Code's own
           --prof-append-timers (main start -> workbench started) plus the external time
           until that line is written.
  workload Runs a scripted GUI workload inside DevLite (src/bench/workload.ts) and samples
           memory/CPU from outside at every checkpoint the workload announces.

WebKit's WebContent/GPU/Networking processes are launched by launchd, not as children,
so they are attributed by "appeared after launch". Close Safari and other WebKit apps
while measuring, or the numbers are wrong. See docs/perf/METHOD.md.
"""
import argparse
import json
import os
import re
import statistics
import signal
import subprocess
import tempfile
import sys
import time

DEFAULT_APP = "src-tauri/target/release/bundle/macos/DevLite.app"
WEBKIT_RE = re.compile(r"com\.apple\.WebKit\.")


def binary_of(app: str) -> str:
    return os.path.join(os.path.abspath(app), "Contents", "MacOS", "devlite")


def ps_table() -> list[tuple[int, int, str]]:
    out = subprocess.run(["ps", "-axo", "pid=,rss=,comm="], capture_output=True, text=True, check=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3:
            rows.append((int(parts[0]), int(parts[1]), parts[2]))
    return rows


def ps_tree() -> list[tuple[int, int, str]]:
    """(pid, ppid, command) for every process."""
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,comm="], capture_output=True, text=True, check=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3:
            rows.append((int(parts[0]), int(parts[1]), parts[2]))
    return rows


def footprint_mb(pid: int) -> float | None:
    """macOS physical footprint (what Activity Monitor calls Memory)."""
    try:
        out = subprocess.run(["footprint", str(pid)], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)", out)
    if not m:
        return None
    value, unit = float(m.group(1)), m.group(2)
    return value / 1024 if unit == "KB" else value * 1024 if unit == "GB" else value


def cpu_percent(pids: list[int], seconds: int) -> dict[int, float]:
    """Average CPU % over `seconds`, using the second sample of `top` (the first is since boot)."""
    args = ["top", "-l", "2", "-s", str(seconds), "-stats", "pid,cpu"]
    for pid in pids:
        args += ["-pid", str(pid)]
    out = subprocess.run(args, capture_output=True, text=True).stdout
    second = out.split("PID")[-1]
    result: dict[int, float] = {}
    for line in second.splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 2 and parts[0].isdigit():
            result[int(parts[0])] = float(parts[1])
    return result


def report(group: dict[int, str], cpu_window: int) -> dict:
    rss = {pid: kb for pid, kb, _ in ps_table() if pid in group}
    cpu = cpu_percent(list(group), cpu_window)
    procs = []
    for pid, name in group.items():
        procs.append({
            "pid": pid,
            "name": name,
            "rss_mb": round(rss.get(pid, 0) / 1024, 1),
            "footprint_mb": footprint_mb(pid),
            "cpu_pct": cpu.get(pid),
        })
    totals = {
        "rss_mb": round(sum(p["rss_mb"] for p in procs), 1),
        "footprint_mb": round(sum(p["footprint_mb"] or 0 for p in procs), 1),
        "cpu_pct": round(sum(p["cpu_pct"] or 0 for p in procs), 2),
    }
    return {"processes": procs, "totals": totals}


def open_args(a: argparse.Namespace, *, wait: bool, env: dict[str, str], log: str | None = None) -> list[str]:
    """Launch through LaunchServices (`open`) so the window comes to the front.

    Exec'ing the binary directly from a shell leaves the window behind the active app;
    WebKit then throttles the hidden page and never paints, so first paint is never reached.
    """
    args = ["open", "-n"] + (["-W"] if wait else []) + ["-a", os.path.abspath(a.app)]
    for k, v in env.items():
        args += ["--env", f"{k}={v}"]
    if log:
        args += ["--stdout", log, "--stderr", log]
    if a.open:
        args += ["--args", a.open]
    return args


def cmd_startup(a: argparse.Namespace) -> None:
    ready, wall, timed_out = [], [], 0
    exe = binary_of(a.app)
    log = os.path.join(tempfile.gettempdir(), f"devlite-bench-{os.getpid()}.log")
    for i in range(a.runs):
        open(log, "w").close()
        before_app = {pid for pid, _, comm in ps_table() if comm == exe}
        t0 = time.perf_counter()
        try:
            proc = subprocess.run(open_args(a, wait=True, env={"DEVLITE_BENCH_EXIT": "1"}, log=log),
                                  capture_output=True, text=True, timeout=60)
        except subprocess.TimeoutExpired:
            # The window opened behind another app and never painted: stop it, count the run.
            for pid in [p for p, _, comm in ps_table() if comm == exe and p not in before_app]:
                stop(pid)
            timed_out += 1
            print(f"run {i + 1}: no first paint within 60 s (window in background?); app stopped", file=sys.stderr)
            continue
        wall.append((time.perf_counter() - t0) * 1000)
        out = open(log).read()
        m = re.search(r"DEVLITE_READY_MS=(\d+)", out)
        if not m:
            sys.exit(f"run {i + 1}: no ready marker (exit {proc.returncode}). output:\n{out[-2000:]}{proc.stderr[-1000:]}")
        ready.append(int(m.group(1)))
        time.sleep(1)
    if not ready:
        sys.exit("no run reached first paint")
    print(json.dumps({
        "runs": a.runs,
        "timed_out": timed_out,
        "ready_ms": {"median": statistics.median(ready), "min": min(ready), "max": max(ready), "all": ready},
        "launch_to_exit_ms": {"median": round(statistics.median(wall)), "min": round(min(wall)), "max": round(max(wall))},
    }, indent=2))


def stop(pid: int) -> None:
    """SIGTERM, then SIGKILL after 5 s; fails loudly if the app is still running."""
    for sig, wait in ((signal.SIGTERM, 5.0), (signal.SIGKILL, 2.0)):
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            return
        deadline = time.time() + wait
        while time.time() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.1)
    sys.exit(f"could not stop app pid {pid}")


def cmd_idle(a: argparse.Namespace) -> None:
    exe = binary_of(a.app)
    before = {pid for pid, _, comm in ps_table() if WEBKIT_RE.search(comm)}
    before_app = {pid for pid, _, comm in ps_table() if comm == exe}
    subprocess.run(open_args(a, wait=False, env={}), check=True)
    pid = None
    try:
        for _ in range(50):
            new = [p for p, _, comm in ps_table() if comm == exe and p not in before_app]
            if new:
                pid = new[0]
                break
            time.sleep(0.1)
        if pid is None:
            sys.exit("app process not found after launch")
        time.sleep(a.settle)
        group = {pid: "devlite"}
        for other, _, comm in ps_table():
            if WEBKIT_RE.search(comm) and other not in before:
                group[other] = os.path.basename(comm)
        print(json.dumps({"settle_s": a.settle, "cpu_window_s": a.cpu_window, "opened": a.open, **report(group, a.cpu_window)}, indent=2))
    finally:
        if pid is not None:
            stop(pid)


VSCODE = "/Applications/Visual Studio Code.app/Contents/MacOS/Code"


def subtree(root: int) -> dict[int, str]:
    rows = ps_tree()
    out = {root: ""}
    grew = True
    while grew:
        grew = False
        for pid, ppid, comm in rows:
            if ppid in out and pid not in out:
                out[pid] = ""
                grew = True
    names = {pid: os.path.basename(comm) for pid, _, comm in rows}
    return {pid: names.get(pid, "?") for pid in out if pid in names}


def vscode_launch(a: argparse.Namespace) -> None:
    # Quiet, comparable defaults: no update checks, telemetry, or welcome page.
    profile, args = vscode_profile()
    if a.launch != "none":  # "none": an empty window, like DevLite's welcome screen
        args.append(os.path.abspath(a.launch))
    for f in a.files or []:
        args.append(os.path.abspath(f))
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        time.sleep(a.settle)
        group = subtree(proc.pid)
        print(json.dumps({"settle_s": a.settle, "cpu_window_s": a.cpu_window, "opened": a.launch,
                          "files": a.files or [], "version": vscode_version(), **report(group, a.cpu_window)}, indent=2))
    finally:
        stop_tree(proc.pid)
        subprocess.run(["rm", "-rf", profile], check=False)


def vscode_profile() -> tuple[str, list[str]]:
    """A throwaway VS Code profile with quiet, comparable defaults. Returns (dir, base args)."""
    profile = tempfile.mkdtemp(prefix="devlite-bench-vscode-")
    user = os.path.join(profile, "user", "User")
    os.makedirs(user)
    with open(os.path.join(user, "settings.json"), "w") as f:
        json.dump({
            "update.mode": "none",
            "telemetry.telemetryLevel": "off",
            "extensions.autoCheckUpdates": False,
            "extensions.autoUpdate": False,
            "workbench.startupEditor": "none",
            "workbench.enableExperiments": False,
            "security.workspace.trust.enabled": False,
        }, f)
    os.makedirs(os.path.join(profile, "ext"))
    return profile, [VSCODE, "--user-data-dir", os.path.join(profile, "user"), "--extensions-dir",
                     os.path.join(profile, "ext"), "--new-window", "--skip-welcome", "--skip-release-notes"]


def stop_tree(root: int) -> None:
    for pid in sorted(subtree(root), reverse=True):
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.time() + 10
    while time.time() < deadline and len(subtree(root)) > 0:
        time.sleep(0.2)
    for pid in subtree(root):
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def cmd_vscode_startup(a: argparse.Namespace) -> None:
    profile, base = vscode_profile()
    timers = os.path.join(profile, "timers.txt")
    ellapsed, external, notes = [], [], []
    try:
        for i in range(a.runs):
            open(timers, "w").close()
            args = base + ["--prof-append-timers", timers]
            if a.launch != "none":
                args.append(os.path.abspath(a.launch))
            t0 = time.perf_counter()
            proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            line = ""
            while time.perf_counter() - t0 < 120:
                line = open(timers).read().strip()
                if line:
                    break
                time.sleep(0.02)
            ext_ms = (time.perf_counter() - t0) * 1000
            if not line:
                stop_tree(proc.pid)
                sys.exit(f"run {i + 1}: VS Code wrote no startup timers within 120 s")
            parts = line.split("\t")
            ellapsed.append(int(parts[0]))
            external.append(round(ext_ms))
            notes.append(parts[4] if len(parts) > 4 else "")
            try:
                proc.wait(30)  # VS Code exits by itself after writing the timers
            except subprocess.TimeoutExpired:
                stop_tree(proc.pid)
            time.sleep(1)
    finally:
        subprocess.run(["rm", "-rf", profile], check=False)
    print(json.dumps({
        "runs": a.runs,
        "opened": a.launch,
        "version": vscode_version(),
        "ellapsed_ms": {"median": statistics.median(ellapsed), "min": min(ellapsed), "max": max(ellapsed), "all": ellapsed},
        "launch_to_timers_written_ms": {"median": statistics.median(external), "min": min(external), "max": max(external), "all": external},
        "notes": sorted(set(notes)),
    }, indent=2))


def app_group(app_pid: int, webkit_before: set[int]) -> dict[int, str]:
    """DevLite's processes: the app, its WebKit processes (appeared after launch) and children."""
    group = subtree(app_pid)
    group[app_pid] = "devlite"
    for pid, _, comm in ps_table():
        if WEBKIT_RE.search(comm) and pid not in webkit_before:
            group[pid] = os.path.basename(comm)
    return group


def cmd_workload(a: argparse.Namespace) -> None:
    spec = json.loads(a.spec) if a.spec else {}
    spec["scenario"] = a.scenario
    spec.setdefault("holdSeconds", a.hold)
    exe = binary_of(a.app)
    fd, spec_path = tempfile.mkstemp(prefix="devlite-bench-workload-", suffix=".json")
    with os.fdopen(fd, "w") as f:
        json.dump(spec, f)
    log = os.path.join(tempfile.gettempdir(), f"devlite-bench-workload-{os.getpid()}.log")
    open(log, "w").close()
    webkit_before = {pid for pid, _, comm in ps_table() if WEBKIT_RE.search(comm)}
    before_app = {pid for pid, _, comm in ps_table() if comm == exe}
    env = {"DEVLITE_BENCH_WORKLOAD": spec_path}
    # The app's own log level (e.g. RUST_LOG=info to see page loads in the log file).
    if os.environ.get("RUST_LOG"):
        env["RUST_LOG"] = os.environ["RUST_LOG"]
    subprocess.run(open_args(a, wait=False, env=env, log=log), check=True)
    events, pid, pos, exited = [], None, 0, False
    deadline = time.time() + a.timeout
    try:
        while time.time() < deadline:
            if pid is None:
                new = [p for p, _, comm in ps_table() if comm == exe and p not in before_app]
                pid = new[0] if new else None
            with open(log) as f:
                f.seek(pos)
                chunk = f.read()
                pos = f.tell()
            finished = False
            for line in chunk.splitlines():
                if not line.startswith("DEVLITE_BENCH "):
                    continue
                ev = json.loads(line[len("DEVLITE_BENCH "):])
                if ev.get("event") == "checkpoint" and pid is not None:
                    window = max(2, min(a.cpu_window, int(ev.get("holdSeconds", a.hold)) - 4))
                    ev["outside"] = report(app_group(pid, webkit_before), window)
                    ev["outside"]["cpu_window_s"] = window
                    print(f"checkpoint {ev['label']}: {ev['outside']['totals']['footprint_mb']} MB outside, "
                          f"{ev.get('inside', {}).get('totalMb')} MB inside", file=sys.stderr)
                elif ev.get("event") == "result":
                    print(f"result {ev.get('kind')} {ev.get('label', '')}", file=sys.stderr)
                elif ev.get("event") in ("done", "error"):
                    finished = True
                    if ev.get("event") == "error":
                        print(f"workload error: {ev.get('message')}", file=sys.stderr)
                events.append(ev)
            if finished:
                break
            if pid is not None and not [p for p, _, comm in ps_table() if p == pid]:
                # The app may have logged "done" and quit after this pass read the log:
                # read it once more before calling it an error.
                if exited:
                    events.append({"event": "error", "message": "app exited before the workload finished"})
                    break
                exited = True
                continue
            time.sleep(0.2)
        else:
            events.append({"event": "error", "message": f"timed out after {a.timeout} s"})
    finally:
        time.sleep(2)
        if pid is not None:
            try:
                os.kill(pid, 0)
                stop(pid)
            except ProcessLookupError:
                pass
        os.unlink(spec_path)
    out = {"scenario": a.scenario, "opened": a.open, "spec": spec, "events": events}
    text = json.dumps(out, indent=2)
    if a.out:
        with open(a.out, "w") as f:
            f.write(text + "\n")
    print(text)
    if any(e.get("event") == "error" for e in events):
        sys.exit(1)


def vscode_version() -> str:
    out = subprocess.run(["defaults", "read", "/Applications/Visual Studio Code.app/Contents/Info",
                          "CFBundleShortVersionString"], capture_output=True, text=True)
    return out.stdout.strip()


def cmd_vscode(a: argparse.Namespace) -> None:
    if a.launch:
        vscode_launch(a)
        return
    group = {pid: os.path.basename(comm) for pid, _, comm in ps_table()
             if "Visual Studio Code.app" in comm or comm.endswith("/Code")}
    if not group:
        sys.exit("VS Code is not running.")
    print(json.dumps({"cpu_window_s": a.cpu_window, **report(group, a.cpu_window)}, indent=2))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("startup")
    s.add_argument("--app", default=DEFAULT_APP)
    s.add_argument("--runs", type=int, default=5)
    s.add_argument("--open", help="folder to open at startup (devlite <folder>)")
    i = sub.add_parser("idle")
    i.add_argument("--app", default=DEFAULT_APP)
    i.add_argument("--settle", type=int, default=60)
    i.add_argument("--cpu-window", type=int, default=30)
    i.add_argument("--open", help="folder to open at startup (devlite <folder>)")
    v = sub.add_parser("vscode")
    v.add_argument("--cpu-window", type=int, default=30)
    v.add_argument("--launch", help="start a separate VS Code on this folder, or \"none\" for an empty window (throwaway profile)")
    v.add_argument("--settle", type=int, default=60)
    v.add_argument("--files", nargs="*", help="files to open in that window")
    vs = sub.add_parser("vscode-startup")
    vs.add_argument("--runs", type=int, default=5)
    vs.add_argument("--launch", default="none", help="folder to open, or \"none\" for an empty window")
    w = sub.add_parser("workload")
    w.add_argument("scenario", choices=["tabs", "typing", "languages", "terminal", "markdown", "git", "database", "claude"])
    w.add_argument("--app", default=DEFAULT_APP)
    w.add_argument("--open", required=True, help="folder to open (the workload's workspace)")
    w.add_argument("--spec", help="JSON object with scenario parameters (see src/bench/workload.ts)")
    w.add_argument("--hold", type=int, default=15, help="seconds held at each checkpoint")
    w.add_argument("--cpu-window", type=int, default=10)
    w.add_argument("--timeout", type=int, default=1800)
    w.add_argument("--out", help="also write the JSON result to this file")
    a = p.parse_args()
    {"startup": cmd_startup, "idle": cmd_idle, "vscode": cmd_vscode,
     "vscode-startup": cmd_vscode_startup, "workload": cmd_workload}[a.cmd](a)


if __name__ == "__main__":
    main()
