//! Per-process memory and CPU. Called only while the Resources panel is open.
//!
//! - macOS: libproc. Memory is the physical footprint (Activity Monitor's "Memory").
//! - Linux: `/proc`. Memory is the proportional set size (PSS, `smaps_rollup`): shared pages are
//!   split between the processes that share them, so totals do not double-count.
//! - Windows: Toolhelp + `GetProcessTimes` / `K32GetProcessMemoryInfo` (kernel32, declared here so
//!   no new crate is needed). Memory is the private working set (Task Manager's "Memory").
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    /// Physical memory in bytes (see the module docs for what each platform reports).
    pub footprint: u64,
    /// User + system CPU time, nanoseconds.
    pub cpu_ns: u64,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Proc;
    use std::ffi::{c_int, c_void, CStr};
    use std::mem::{size_of, MaybeUninit};
    use std::sync::OnceLock;

    fn bsd_info(pid: c_int) -> Option<libc::proc_bsdinfo> {
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let size = c_int::try_from(size_of::<libc::proc_bsdinfo>()).ok()?;
        // SAFETY: the buffer is a properly sized, writable proc_bsdinfo.
        let n = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast::<c_void>(),
                size,
            )
        };
        // SAFETY: proc_pidinfo filled `size` bytes on success.
        (n == size).then(|| unsafe { info.assume_init() })
    }

    fn rusage(pid: c_int) -> Option<libc::rusage_info_v2> {
        let mut ru = MaybeUninit::<libc::rusage_info_v2>::zeroed();
        // SAFETY: the buffer is a rusage_info_v2, matching the RUSAGE_INFO_V2 flavor.
        let rc =
            unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, ru.as_mut_ptr().cast()) };
        // SAFETY: filled on success (rc == 0).
        (rc == 0).then(|| unsafe { ru.assume_init() })
    }

    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }

    extern "C" {
        fn mach_timebase_info(info: *mut Timebase) -> c_int;
    }

    /// Mach absolute time units → nanoseconds (rusage CPU times are in these units).
    fn timebase() -> (u64, u64) {
        static TB: OnceLock<(u64, u64)> = OnceLock::new();
        *TB.get_or_init(|| {
            let mut info = Timebase { numer: 0, denom: 0 };
            // SAFETY: plain out-parameter call into libSystem.
            let ok = unsafe { mach_timebase_info(&mut info) } == 0 && info.denom != 0;
            if ok {
                (u64::from(info.numer), u64::from(info.denom))
            } else {
                (1, 1)
            }
        })
    }

    fn all_pids() -> Vec<u32> {
        // SAFETY: a null buffer asks for the number of pids.
        let n = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        if n <= 0 {
            return Vec::new();
        }
        let cap = usize::try_from(n).unwrap_or(0) + 64;
        let mut buf = vec![0 as c_int; cap];
        let bytes = c_int::try_from(cap * size_of::<c_int>()).unwrap_or(c_int::MAX);
        // SAFETY: `buf` holds `cap` c_ints, `bytes` is its size.
        let got = unsafe { libc::proc_listallpids(buf.as_mut_ptr().cast(), bytes) };
        buf.truncate(usize::try_from(got).unwrap_or(0));
        buf.into_iter()
            .filter_map(|p| u32::try_from(p).ok())
            .filter(|&p| p > 0)
            .collect()
    }

    /// Parent pid and name for any process; memory and CPU only for the user's own processes.
    fn read(pid: u32) -> Option<Proc> {
        let cpid = c_int::try_from(pid).ok()?;
        let info = bsd_info(cpid)?;
        // SAFETY: pbi_name / pbi_comm are NUL-terminated fixed arrays.
        let name = unsafe {
            let n = CStr::from_ptr(info.pbi_name.as_ptr());
            if n.to_bytes().is_empty() {
                CStr::from_ptr(info.pbi_comm.as_ptr())
            } else {
                n
            }
        }
        .to_string_lossy()
        .into_owned();
        let (footprint, cpu_ns) = rusage(cpid).map_or((0, 0), |ru| {
            let (numer, denom) = timebase();
            let ticks = ru.ri_user_time.saturating_add(ru.ri_system_time);
            let ns = u64::try_from(u128::from(ticks) * u128::from(numer) / u128::from(denom))
                .unwrap_or(u64::MAX);
            (ru.ri_phys_footprint, ns)
        });
        Some(Proc {
            pid,
            ppid: info.pbi_ppid,
            name,
            footprint,
            cpu_ns,
        })
    }

    pub fn processes() -> Vec<Proc> {
        all_pids().into_iter().filter_map(read).collect()
    }

    type Responsible = unsafe extern "C" fn(c_int) -> c_int;

    /// `responsibility_get_pid_responsible_for_pid` (libSystem, not in public headers): the app
    /// a helper process works for. WebKit's processes are started by launchd, so this is the
    /// only way to attribute them. Looked up at run time; `None` if the symbol is missing.
    pub fn responsible_pid(pid: u32) -> Option<u32> {
        static SYM: OnceLock<Option<Responsible>> = OnceLock::new();
        let f = (*SYM.get_or_init(|| {
            let name = c"responsibility_get_pid_responsible_for_pid";
            // SAFETY: dlsym with RTLD_DEFAULT and a NUL-terminated name.
            let p = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
            // SAFETY: the symbol has this C signature (int (*)(pid_t)).
            (!p.is_null()).then(|| unsafe { std::mem::transmute::<*mut c_void, Responsible>(p) })
        }))?;
        // SAFETY: the function takes any pid and returns -1 on error.
        let r = unsafe { f(c_int::try_from(pid).ok()?) };
        u32::try_from(r).ok().filter(|&r| r > 0)
    }

    pub fn attribution_supported() -> bool {
        responsible_pid(std::process::id()).is_some()
    }
}

/// `/proc` parsing, kept pure so it is unit-tested on every platform.
#[cfg(any(target_os = "linux", test))]
pub mod linux_parse {
    /// `(name, ppid, utime + stime in clock ticks)` from `/proc/<pid>/stat`. The name is in
    /// parentheses and may itself contain spaces and parentheses, so fields are counted from the
    /// last `)`.
    pub fn stat(text: &str) -> Option<(String, u32, u64)> {
        let open = text.find('(')?;
        let close = text.rfind(')')?;
        let name = text.get(open + 1..close)?.to_string();
        // After ")": state(3) ppid(4) … utime(14) stime(15); index 0 here is field 3.
        let fields: Vec<&str> = text.get(close + 1..)?.split_whitespace().collect();
        let ppid = fields.get(1)?.parse().ok()?;
        let utime: u64 = fields.get(11)?.parse().ok()?;
        let stime: u64 = fields.get(12)?.parse().ok()?;
        Some((name, ppid, utime.saturating_add(stime)))
    }

    /// Bytes for a `Key:   123 kB` line of `smaps_rollup` or `status`.
    pub fn kb_field(text: &str, key: &str) -> Option<u64> {
        text.lines().find_map(|l| {
            let rest = l.strip_prefix(key)?.strip_prefix(':')?;
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            Some(kb.saturating_mul(1024))
        })
    }

    /// The program name from `/proc/<pid>/cmdline` (argv[0] without its directory). `comm` is
    /// cut to 15 bytes ("WebKitWebProces"), so this is preferred when readable.
    pub fn argv0_name(cmdline: &[u8]) -> Option<String> {
        let first = cmdline.split(|&b| b == 0).next()?;
        let s = String::from_utf8_lossy(first);
        let name = s.rsplit('/').next()?.trim();
        (!name.is_empty()).then(|| name.to_string())
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::linux_parse;
    use super::Proc;
    use std::sync::OnceLock;

    fn clock_ticks() -> u64 {
        static TICKS: OnceLock<u64> = OnceLock::new();
        // SAFETY: sysconf has no preconditions.
        *TICKS.get_or_init(|| {
            u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) })
                .ok()
                .filter(|&t| t > 0)
                .unwrap_or(100)
        })
    }

    fn read(pid: u32) -> Option<Proc> {
        let dir = format!("/proc/{pid}");
        let stat = std::fs::read_to_string(format!("{dir}/stat")).ok()?;
        let (comm, ppid, ticks) = linux_parse::stat(&stat)?;
        let name = std::fs::read(format!("{dir}/cmdline"))
            .ok()
            .and_then(|c| linux_parse::argv0_name(&c))
            .filter(|n| n.starts_with(comm.as_str()))
            .unwrap_or(comm);
        // Only the user's own processes are readable here; others get 0, like on macOS.
        let footprint = std::fs::read_to_string(format!("{dir}/smaps_rollup"))
            .ok()
            .and_then(|t| linux_parse::kb_field(&t, "Pss"))
            .or_else(|| {
                std::fs::read_to_string(format!("{dir}/status"))
                    .ok()
                    .and_then(|t| linux_parse::kb_field(&t, "RssAnon"))
            })
            .unwrap_or(0);
        Some(Proc {
            pid,
            ppid,
            name,
            footprint,
            cpu_ns: ticks.saturating_mul(1_000_000_000 / clock_ticks()),
        })
    }

    pub fn processes() -> Vec<Proc> {
        let Ok(dir) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
            .filter(|&p| p > 0)
            .filter_map(read)
            .collect()
    }

    pub fn responsible_pid(_pid: u32) -> Option<u32> {
        None
    }

    pub fn attribution_supported() -> bool {
        false
    }
}

/// Windows reports a parent pid even after the parent exited and its pid was reused, so a link
/// is kept only if the parent started before the child. Pure, so it is tested everywhere.
#[cfg(any(windows, test))]
pub fn drop_stale_parents(procs: &mut [Proc], created: &std::collections::HashMap<u32, u64>) {
    for p in procs.iter_mut() {
        let (Some(child), Some(parent)) = (created.get(&p.pid), created.get(&p.ppid)) else {
            continue;
        };
        if parent > child {
            p.ppid = 0;
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::Proc;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::mem::size_of;

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; MAX_PATH],
    }

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn ticks(self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }
    }

    /// PROCESS_MEMORY_COUNTERS_EX2 (Windows 10 21H1+). Older systems reject its size; the
    /// shorter PROCESS_MEMORY_COUNTERS_EX is used there.
    #[repr(C)]
    #[derive(Default)]
    struct MemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
        private_working_set_size: usize,
        shared_commit_usage: u64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetProcessTimes(
            process: Handle,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn K32GetProcessMemoryInfo(process: Handle, counters: *mut c_void, cb: u32) -> i32;
    }

    /// (creation time, CPU ns, private bytes) for a process this user may query.
    fn details(pid: u32) -> Option<(u64, u64, u64)> {
        // SAFETY: OpenProcess with a plain pid; a null handle means no access.
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if h.is_null() {
            return None;
        }
        let (mut created, mut exited, mut kernel, mut user) = Default::default();
        // SAFETY: valid handle and four writable FILETIMEs.
        let times = unsafe { GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) } != 0;
        let mut mem = MemoryCounters::default();
        let full = u32::try_from(size_of::<MemoryCounters>()).unwrap_or(0);
        // The EX layout ends before `private_working_set_size`.
        let ex = full - u32::try_from(size_of::<usize>() + size_of::<u64>()).unwrap_or(0);
        mem.cb = full;
        // SAFETY: `mem` is at least `cb` bytes and writable.
        let bytes = if unsafe { K32GetProcessMemoryInfo(h, (&mut mem as *mut MemoryCounters).cast(), full) } != 0 {
            mem.private_working_set_size as u64
        } else {
            mem.cb = ex;
            // SAFETY: as above, with the shorter EX size.
            if unsafe { K32GetProcessMemoryInfo(h, (&mut mem as *mut MemoryCounters).cast(), ex) } != 0 {
                mem.private_usage as u64
            } else {
                0
            }
        };
        // SAFETY: the handle came from OpenProcess.
        unsafe { CloseHandle(h) };
        let cpu_ns = if times {
            kernel.ticks().saturating_add(user.ticks()).saturating_mul(100)
        } else {
            0
        };
        Some((created.ticks(), cpu_ns, bytes))
    }

    pub fn processes() -> Vec<Proc> {
        // SAFETY: a process snapshot; released below.
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut created = HashMap::new();
        // SAFETY: zero is a valid bit pattern for this plain C struct.
        let mut entry: ProcessEntry32W = unsafe { std::mem::zeroed() };
        entry.dw_size = u32::try_from(size_of::<ProcessEntry32W>()).unwrap_or(0);
        // SAFETY: valid snapshot handle and a sized entry.
        let mut ok = unsafe { Process32FirstW(snap, &mut entry) } != 0;
        while ok {
            let pid = entry.th32_process_id;
            if pid > 0 {
                let len = entry.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(MAX_PATH);
                let name = String::from_utf16_lossy(&entry.sz_exe_file[..len]);
                let (start, cpu_ns, footprint) = details(pid).unwrap_or((0, 0, 0));
                if start > 0 {
                    created.insert(pid, start);
                }
                out.push(Proc {
                    pid,
                    ppid: entry.th32_parent_process_id,
                    name,
                    footprint,
                    cpu_ns,
                });
            }
            // SAFETY: as above.
            ok = unsafe { Process32NextW(snap, &mut entry) } != 0;
        }
        // SAFETY: the handle came from CreateToolhelp32Snapshot.
        unsafe { CloseHandle(snap) };
        super::drop_stale_parents(&mut out, &created);
        out
    }

    pub fn responsible_pid(_pid: u32) -> Option<u32> {
        None
    }

    pub fn attribution_supported() -> bool {
        false
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod imp {
    use super::Proc;
    pub fn processes() -> Vec<Proc> {
        Vec::new()
    }
    pub fn responsible_pid(_pid: u32) -> Option<u32> {
        None
    }
    pub fn attribution_supported() -> bool {
        false
    }
}

pub use imp::{attribution_supported, responsible_pid};

pub fn supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux", windows))
}

/// The process table: name and parent for every process; footprint/CPU where readable.
pub fn table() -> HashMap<u32, Proc> {
    imp::processes().into_iter().map(|p| (p.pid, p)).collect()
}

/// `root` and all its descendants, root first.
pub fn subtree(table: &HashMap<u32, Proc>, root: u32) -> Vec<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in table.values() {
        if p.pid != p.ppid {
            children.entry(p.ppid).or_default().push(p.pid);
        }
    }
    let mut out = Vec::new();
    if !table.contains_key(&root) {
        return out;
    }
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        if out.contains(&pid) || out.len() > 10_000 {
            continue;
        }
        out.push(pid);
        if let Some(c) = children.get(&pid) {
            let mut c = c.clone();
            c.sort_unstable_by(|a, b| b.cmp(a));
            stack.extend(c);
        }
    }
    out
}

/// Which window (WebView) process a name belongs to: `(label, detail)`, or `None`.
///
/// macOS/Linux: WebKit (`com.apple.WebKit.*`, WebKitGTK's `WebKit*Process`).
/// Windows: Microsoft Edge WebView2 (`msedgewebview2.exe`).
pub fn webview_process(name: &str) -> Option<(String, &'static str)> {
    let short = if let Some(rest) = name.strip_prefix("com.apple.WebKit.") {
        rest
    } else {
        match name {
            "WebKitWebProcess" => "WebContent",
            "WebKitNetworkProcess" => "Networking",
            "WebKitGPUProcess" => "GPU",
            n if n.eq_ignore_ascii_case("msedgewebview2.exe") || n == "msedgewebview2" => {
                return Some(("WebView2".into(), "Microsoft Edge WebView2 (renders the window)"));
            }
            n if n.starts_with("com.apple.WebKit") => "",
            _ => return None,
        }
    };
    let detail = match short {
        "WebContent" => "Renders the window (UI, editors, JavaScript)",
        "GPU" => "Drawing and compositing",
        "Networking" => "WebView networking (local assets)",
        _ => "WebKit helper",
    };
    let label = if short.is_empty() {
        "WebKit".to_string()
    } else {
        format!("WebKit {short}")
    };
    Some((label, detail))
}

/// Who a process works for, for platforms without macOS's responsibility API: DevLite for
/// every process in its own tree (WebKitGTK and WebView2 start their processes as children).
pub fn responsible_by_tree(table: &HashMap<u32, Proc>, app_pid: u32) -> impl Fn(u32) -> Option<u32> {
    let tree: std::collections::HashSet<u32> = subtree(table, app_pid).into_iter().collect();
    move |pid| tree.contains(&pid).then_some(app_pid)
}
