//! Language-server registry: built-in defaults plus the user's `language_servers.json` in the
//! app data folder. That file is edited by the user only; the WebView cannot write it, so it
//! cannot make the app run an arbitrary program.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

pub const OVERRIDES_FILE: &str = "language_servers.json";
pub const DEFAULT_IDLE_SHUTDOWN_SECS: u64 = 300;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerSpec {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// DevLite language ids (see src/modules/languages/registry.ts).
    pub languages: Vec<String>,
    #[serde(default)]
    pub root_markers: Vec<String>,
    #[serde(default)]
    pub initialization_options: Value,
    #[serde(default = "default_idle")]
    pub idle_shutdown_secs: u64,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn default_idle() -> u64 {
    DEFAULT_IDLE_SHUTDOWN_SECS
}
fn yes() -> bool {
    true
}

/// A partial entry in the overrides file (any field may be given).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Override {
    command: Option<String>,
    args: Option<Vec<String>>,
    languages: Option<Vec<String>>,
    root_markers: Option<Vec<String>>,
    initialization_options: Option<Value>,
    idle_shutdown_secs: Option<u64>,
    enabled: Option<bool>,
}

fn spec(command: &str, args: &[&str], languages: &[&str], markers: &[&str]) -> ServerSpec {
    ServerSpec {
        command: command.into(),
        args: args.iter().map(|s| (*s).into()).collect(),
        languages: languages.iter().map(|s| (*s).into()).collect(),
        root_markers: markers.iter().map(|s| (*s).into()).collect(),
        initialization_options: Value::Null,
        idle_shutdown_secs: DEFAULT_IDLE_SHUTDOWN_SECS,
        enabled: true,
    }
}

pub fn defaults() -> BTreeMap<String, ServerSpec> {
    let git = ".git";
    let mut m = BTreeMap::new();
    let mut add = |id: &str, s: ServerSpec| {
        m.insert(id.to_string(), s);
    };
    // One tsserver instead of a syntax + semantic pair: measured ~150 MB less RSS on a small
    // project with the same diagnostics/completion results (docs/perf/phase-6.md).
    add(
        "typescript",
        ServerSpec {
            initialization_options: serde_json::json!({ "tsserver": { "useSyntaxServer": "never" } }),
            ..spec(
                "typescript-language-server",
                &["--stdio"],
                &["javascript", "jsx", "typescript", "tsx"],
                &["tsconfig.json", "jsconfig.json", "package.json", git],
            )
        },
    );
    add(
        "pyright",
        spec(
            "pyright-langserver",
            &["--stdio"],
            &["python"],
            &[
                "pyrightconfig.json",
                "pyproject.toml",
                "setup.py",
                "setup.cfg",
                "requirements.txt",
                git,
            ],
        ),
    );
    add(
        "gopls",
        spec("gopls", &[], &["go"], &["go.work", "go.mod", git]),
    );
    add(
        "rust-analyzer",
        spec("rust-analyzer", &[], &["rust"], &["Cargo.toml", git]),
    );
    // `${dataDir}`: a per-project folder in DevLite's cache (jdtls keeps its index there).
    add(
        "jdtls",
        spec(
            "jdtls",
            &["-data", "${dataDir}"],
            &["java"],
            &[
                "pom.xml",
                "build.gradle",
                "build.gradle.kts",
                "settings.gradle",
                ".project",
                git,
            ],
        ),
    );
    // Background indexing off: it indexes the whole project in the background (CPU + RAM).
    add(
        "clangd",
        spec(
            "clangd",
            &["--background-index=false"],
            &["c", "cpp"],
            &[
                "compile_commands.json",
                "compile_flags.txt",
                ".clangd",
                "CMakeLists.txt",
                git,
            ],
        ),
    );
    add(
        "html",
        spec(
            "vscode-html-language-server",
            &["--stdio"],
            &["html"],
            &["package.json", git],
        ),
    );
    add(
        "css",
        spec(
            "vscode-css-language-server",
            &["--stdio"],
            &["css", "scss"],
            &["package.json", git],
        ),
    );
    add(
        "json",
        spec(
            "vscode-json-language-server",
            &["--stdio"],
            &["json"],
            &["package.json", git],
        ),
    );
    add(
        "vue",
        spec(
            "vue-language-server",
            &["--stdio"],
            &["vue"],
            &["package.json", git],
        ),
    );
    add(
        "svelte",
        spec(
            "svelteserver",
            &["--stdio"],
            &["svelte"],
            &["package.json", git],
        ),
    );
    add(
        "intelephense",
        spec(
            "intelephense",
            &["--stdio"],
            &["php"],
            &["composer.json", git],
        ),
    );
    add(
        "ruby-lsp",
        spec("ruby-lsp", &[], &["ruby"], &["Gemfile", git]),
    );
    add(
        "csharp-ls",
        spec("csharp-ls", &[], &["csharp"], &["*.sln", "*.csproj", git]),
    );
    add(
        "yaml",
        spec("yaml-language-server", &["--stdio"], &["yaml"], &[git]),
    );
    add("lemminx", spec("lemminx", &[], &["xml"], &[git]));
    add(
        "marksman",
        spec(
            "marksman",
            &["server"],
            &["markdown"],
            &[".marksman.toml", git],
        ),
    );
    add(
        "dockerfile",
        spec("docker-langserver", &["--stdio"], &["dockerfile"], &[git]),
    );
    add(
        "bash",
        spec("bash-language-server", &["start"], &["shell"], &[git]),
    );
    add("taplo", spec("taplo", &["lsp", "stdio"], &["toml"], &[git]));
    add(
        "sqls",
        spec(
            "sqls",
            &[],
            &["sql", "postgresql", "mysql", "sqlite"],
            &[git],
        ),
    );
    add(
        "graphql",
        spec(
            "graphql-lsp",
            &["server", "-m", "stream"],
            &["graphql"],
            &[".graphqlrc", ".graphqlrc.yml", "graphql.config.js", git],
        ),
    );
    m
}

/// Defaults merged with the user's overrides file (if present). A broken file is an error that
/// the UI shows, rather than being silently ignored.
pub fn load(data_dir: &Path) -> AppResult<BTreeMap<String, ServerSpec>> {
    let mut specs = defaults();
    let path = data_dir.join(OVERRIDES_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(specs),
        Err(e) => return Err(e.into()),
    };
    let overrides: BTreeMap<String, Override> = serde_json::from_str(&text)
        .map_err(|e| AppError::Unsupported(format!("{OVERRIDES_FILE}: {e}")))?;
    for (id, o) in overrides {
        let entry = match specs.get_mut(&id) {
            Some(s) => s,
            None => {
                let (Some(command), Some(languages)) = (o.command.clone(), o.languages.clone())
                else {
                    return Err(AppError::Unsupported(format!(
                        "{OVERRIDES_FILE}: new server \"{id}\" needs \"command\" and \"languages\""
                    )));
                };
                specs.entry(id.clone()).or_insert(ServerSpec {
                    command,
                    languages,
                    ..spec("", &[], &[], &[])
                })
            }
        };
        if let Some(v) = o.command {
            entry.command = v;
        }
        if let Some(v) = o.args {
            entry.args = v;
        }
        if let Some(v) = o.languages {
            entry.languages = v;
        }
        if let Some(v) = o.root_markers {
            entry.root_markers = v;
        }
        if let Some(v) = o.initialization_options {
            entry.initialization_options = v;
        }
        if let Some(v) = o.idle_shutdown_secs {
            entry.idle_shutdown_secs = v;
        }
        if let Some(v) = o.enabled {
            entry.enabled = v;
        }
    }
    Ok(specs)
}

/// First enabled server for a language.
pub fn for_language<'a>(
    specs: &'a BTreeMap<String, ServerSpec>,
    language: &str,
) -> Option<(&'a String, &'a ServerSpec)> {
    specs
        .iter()
        .find(|(_, s)| s.enabled && s.languages.iter().any(|l| l == language))
}

fn marker_present(dir: &Path, marker: &str) -> bool {
    if let Some(suffix) = marker.strip_prefix('*') {
        std::fs::read_dir(dir)
            .map(|rd| {
                rd.flatten()
                    .any(|e| e.file_name().to_string_lossy().ends_with(suffix))
            })
            .unwrap_or(false)
    } else {
        dir.join(marker).exists()
    }
}

/// Nearest folder (from the file's folder up to `workspace_root`) containing a root marker;
/// the workspace root otherwise. Never leaves the workspace.
pub fn find_root(file: &Path, workspace_root: &Path, markers: &[String]) -> PathBuf {
    let mut dir = file.parent();
    while let Some(d) = dir {
        if !d.starts_with(workspace_root) {
            break;
        }
        if markers
            .iter()
            .filter(|m| m.as_str() != ".git" || d == workspace_root)
            .any(|m| marker_present(d, m))
        {
            return d.to_path_buf();
        }
        if d == workspace_root {
            break;
        }
        dir = d.parent();
    }
    workspace_root.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn overrides_merge_and_validate() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(OVERRIDES_FILE),
            r#"{ "pyright": { "command": "/opt/pyright-langserver", "idleShutdownSecs": 0 },
                 "gopls": { "enabled": false },
                 "zls": { "command": "zls", "languages": ["zig"] } }"#,
        )
        .unwrap();
        let specs = load(dir.path()).unwrap();
        assert_eq!(specs["pyright"].command, "/opt/pyright-langserver");
        assert_eq!(specs["pyright"].args, vec!["--stdio"]);
        assert_eq!(specs["pyright"].idle_shutdown_secs, 0);
        assert!(for_language(&specs, "go").is_none());
        assert_eq!(for_language(&specs, "zig").unwrap().0, "zls");

        fs::write(
            dir.path().join(OVERRIDES_FILE),
            r#"{ "pyright": { "comand": "typo" } }"#,
        )
        .unwrap();
        assert!(load(dir.path()).is_err());
        fs::write(
            dir.path().join(OVERRIDES_FILE),
            r#"{ "new": { "command": "x" } }"#,
        )
        .unwrap();
        assert!(load(dir.path()).is_err());
    }

    #[test]
    fn every_language_maps_to_one_server() {
        let specs = defaults();
        for lang in [
            "typescript",
            "tsx",
            "python",
            "go",
            "rust",
            "java",
            "c",
            "cpp",
        ] {
            assert!(for_language(&specs, lang).is_some(), "{lang}");
        }
    }

    #[test]
    fn root_detection_stays_in_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("ws");
        fs::create_dir_all(ws.join("packages/app/src")).unwrap();
        fs::write(ws.join("packages/app/package.json"), "{}").unwrap();
        fs::write(dir.path().join("package.json"), "{}").unwrap(); // outside: ignored
        let markers: Vec<String> = vec!["package.json".into(), ".git".into()];
        assert_eq!(
            find_root(&ws.join("packages/app/src/a.ts"), &ws, &markers),
            ws.join("packages/app")
        );
        assert_eq!(find_root(&ws.join("other/b.ts"), &ws, &markers), ws);
        fs::create_dir_all(ws.join("x")).unwrap();
        fs::write(ws.join("x/Proj.csproj"), "").unwrap();
        assert_eq!(
            find_root(&ws.join("x/a.cs"), &ws, &["*.csproj".to_string()]),
            ws.join("x")
        );
    }
}
