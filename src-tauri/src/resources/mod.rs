//! Resource manager (Phase 9): what DevLite is running and what it costs.
//!
//! The registry is assembled on request from the managers that own each resource (terminals,
//! language servers, database connections), so it can never disagree with them. Process
//! memory/CPU is read only when asked, i.e. while the Resources panel is open.
pub mod procs;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;

use procs::Proc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ResourceKind {
    App,
    WebView,
    Terminal,
    LanguageServer,
    Database,
    Other,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    pub pid: u32,
    pub name: String,
    pub footprint_bytes: u64,
    /// Percent of one core since the previous sample; `None` on the first sample.
    pub cpu_percent: Option<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceEntry {
    pub kind: ResourceKind,
    /// The owning manager's id (terminal id, language-server instance id, connection id).
    pub id: Option<i64>,
    pub label: String,
    pub detail: String,
    pub processes: Vec<ProcessUsage>,
    pub footprint_bytes: u64,
    pub cpu_percent: Option<f64>,
    /// Idle: a terminal with nothing running, a language server with no open document.
    pub idle: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceReport {
    /// Process figures are available on this platform.
    pub supported: bool,
    /// WebKit processes could be attributed to DevLite.
    pub webview_attributed: bool,
    pub entries: Vec<ResourceEntry>,
    pub total_footprint_bytes: u64,
    pub total_cpu_percent: Option<f64>,
    pub sample_ms: u64,
}

/// What the managers report, gathered by the command layer.
pub struct Inputs {
    pub terminals: Vec<crate::terminal::TerminalInfo>,
    pub language_servers: Vec<crate::lsp::InstanceStatus>,
    pub databases: Vec<i64>,
}

/// Remembers the previous CPU times to turn them into percentages.
#[derive(Default)]
pub struct Sampler {
    last: Mutex<Option<(Instant, HashMap<u32, u64>)>>,
}

impl Sampler {
    pub fn report(&self, inputs: &Inputs) -> ResourceReport {
        let started = Instant::now();
        let table = procs::table();
        let now = Instant::now();
        let prev = self.last.lock().ok().and_then(|mut l| {
            l.replace((now, table.iter().map(|(p, i)| (*p, i.cpu_ns)).collect()))
        });
        let cpu = |pid: u32, cpu_ns: u64| -> Option<f64> {
            let (t0, times) = prev.as_ref()?;
            let before = *times.get(&pid)?;
            let wall = now.duration_since(*t0).as_nanos() as f64;
            (wall > 0.0)
                .then(|| (cpu_ns.saturating_sub(before) as f64 / wall * 1000.0).round() / 10.0)
        };
        let app_pid = std::process::id();
        let mut r = if cfg!(target_os = "macos") {
            build(app_pid, &table, inputs, procs::responsible_pid, &cpu)
        } else {
            // WebKitGTK (Linux) and WebView2 (Windows) start their processes as our children.
            let responsible = procs::responsible_by_tree(&table, app_pid);
            build(app_pid, &table, inputs, responsible, &cpu)
        };
        r.sample_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        r
    }
}

fn usage(p: &Proc, cpu: &dyn Fn(u32, u64) -> Option<f64>) -> ProcessUsage {
    ProcessUsage {
        pid: p.pid,
        name: p.name.clone(),
        footprint_bytes: p.footprint,
        cpu_percent: cpu(p.pid, p.cpu_ns),
    }
}

/// The sample an entry's figures come from.
struct Sample<'a> {
    table: &'a HashMap<u32, Proc>,
    cpu: &'a dyn Fn(u32, u64) -> Option<f64>,
}

fn entry(
    s: &Sample<'_>,
    kind: ResourceKind,
    id: Option<i64>,
    label: String,
    detail: String,
    idle: bool,
    pids: &[u32],
) -> ResourceEntry {
    let processes: Vec<ProcessUsage> = pids
        .iter()
        .filter_map(|p| s.table.get(p))
        .map(|p| usage(p, s.cpu))
        .collect();
    let footprint_bytes = processes.iter().map(|p| p.footprint_bytes).sum();
    let cpu_percent = if processes.is_empty() || processes.iter().any(|p| p.cpu_percent.is_none()) {
        None
    } else {
        Some((processes.iter().filter_map(|p| p.cpu_percent).sum::<f64>() * 10.0).round() / 10.0)
    };
    ResourceEntry {
        kind,
        id,
        label,
        detail,
        processes,
        footprint_bytes,
        cpu_percent,
        idle,
    }
}

/// Groups the process table into entries. Pure, so it is tested with a synthetic table.
pub fn build(
    app_pid: u32,
    table: &HashMap<u32, Proc>,
    inputs: &Inputs,
    responsible: impl Fn(u32) -> Option<u32>,
    cpu: &dyn Fn(u32, u64) -> Option<f64>,
) -> ResourceReport {
    let sample = Sample { table, cpu };
    let mut entries = Vec::new();
    let mut claimed: HashSet<u32> = HashSet::from([app_pid]);

    entries.push(entry(
        &sample,
        ResourceKind::App,
        None,
        "DevLite".into(),
        "Main process (Rust core, database connections)".into(),
        false,
        &[app_pid],
    ));

    let mut webkit: Vec<(u32, String, &'static str)> = table
        .values()
        .filter(|p| p.pid != app_pid)
        .filter_map(|p| procs::webview_process(&p.name).map(|(label, detail)| (p.pid, label, detail)))
        .filter(|w| responsible(w.0) == Some(app_pid))
        .collect();
    webkit.sort_unstable_by_key(|w| w.0);
    let webview_attributed = responsible(app_pid).is_some();
    for (pid, label, detail) in webkit {
        claimed.insert(pid);
        entries.push(entry(
            &sample,
            ResourceKind::WebView,
            None,
            label,
            detail.into(),
            false,
            &[pid],
        ));
    }

    let app_tree = procs::subtree(table, app_pid);
    for t in &inputs.terminals {
        let pids = t.pid.map(|p| procs::subtree(table, p)).unwrap_or_default();
        claimed.extend(&pids);
        let shell = pids
            .first()
            .and_then(|p| table.get(p))
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "shell".into());
        let running: Vec<String> = pids
            .iter()
            .skip(1)
            .filter_map(|p| table.get(p))
            .map(|p| p.name.clone())
            .take(3)
            .collect();
        let detail = if running.is_empty() {
            shell
        } else {
            format!("{shell} → {}", running.join(", "))
        };
        entries.push(entry(
            &sample,
            ResourceKind::Terminal,
            Some(i64::from(t.id)),
            format!("Terminal {}", t.id),
            detail,
            !t.busy,
            &pids,
        ));
    }
    for s in &inputs.language_servers {
        let pids = procs::subtree(table, s.pid);
        claimed.extend(&pids);
        let root = std::path::Path::new(&s.root)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let docs = format!(
            "{} open document{}",
            s.open_documents,
            if s.open_documents == 1 { "" } else { "s" }
        );
        entries.push(entry(
            &sample,
            ResourceKind::LanguageServer,
            i64::try_from(s.id).ok(),
            format!("{} ({root})", s.server_id),
            docs,
            s.open_documents == 0,
            &pids,
        ));
    }
    for id in &inputs.databases {
        entries.push(entry(
            &sample,
            ResourceKind::Database,
            Some(*id),
            format!("Database connection {id}"),
            "Runs inside the main process".into(),
            false,
            &[],
        ));
    }
    let others: Vec<u32> = app_tree
        .into_iter()
        .filter(|p| !claimed.contains(p))
        .collect();
    if !others.is_empty() {
        let names: Vec<String> = others
            .iter()
            .filter_map(|p| table.get(p))
            .map(|p| p.name.clone())
            .take(4)
            .collect();
        entries.push(entry(
            &sample,
            ResourceKind::Other,
            None,
            "Other child processes".into(),
            names.join(", "),
            false,
            &others,
        ));
    }

    let counted: Vec<&ProcessUsage> = {
        let mut seen = HashSet::new();
        entries
            .iter()
            .flat_map(|e| e.processes.iter())
            .filter(|p| seen.insert(p.pid))
            .collect()
    };
    let total_footprint_bytes = counted.iter().map(|p| p.footprint_bytes).sum();
    let total_cpu_percent = if counted.iter().any(|p| p.cpu_percent.is_none()) {
        None
    } else {
        Some((counted.iter().filter_map(|p| p.cpu_percent).sum::<f64>() * 10.0).round() / 10.0)
    };
    ResourceReport {
        supported: procs::supported(),
        webview_attributed,
        entries,
        total_footprint_bytes,
        total_cpu_percent,
        sample_ms: 0,
    }
}
