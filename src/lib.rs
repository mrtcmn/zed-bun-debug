use std::env;

use serde_json::{json, Value};
use zed_extension_api::{
    register_extension, DebugAdapterBinary, DebugConfig, DebugRequest, DebugScenario,
    DebugTaskDefinition, Extension, StartDebuggingRequestArguments,
    StartDebuggingRequestArgumentsRequest, Worktree,
};

const ADAPTER_NAME: &str = "Bun";
/// Path inside the extension package to the bundled DAP shim. `bun build`
/// emits this as a single self-contained file at install/dev time.
const SHIM_RELATIVE_PATH: &str = "adapter/dist/server.js";

struct BunDebug;

impl Extension for BunDebug {
    fn new() -> Self {
        BunDebug
    }

    fn get_dap_binary(
        &mut self,
        adapter_name: String,
        config: DebugTaskDefinition,
        user_provided_debug_adapter_path: Option<String>,
        worktree: &Worktree,
    ) -> Result<DebugAdapterBinary, String> {
        if adapter_name != ADAPTER_NAME {
            return Err(format!("Unknown adapter '{adapter_name}'"));
        }

        let parsed: Value = serde_json::from_str(&config.config)
            .map_err(|e| format!("Invalid debug configuration JSON: {e}"))?;

        let request = self.dap_request_kind(adapter_name.clone(), parsed.clone())?;

        // Locate the shim. If the user supplies an override path (e.g. for
        // local development), use it; otherwise resolve against the
        // extension's own working directory.
        let shim_path = if let Some(p) = user_provided_debug_adapter_path {
            p
        } else {
            let cwd = env::current_dir()
                .map_err(|e| format!("Cannot resolve extension directory: {e}"))?;
            cwd.join(SHIM_RELATIVE_PATH)
                .to_str()
                .ok_or_else(|| "Shim path is not valid UTF-8".to_string())?
                .to_string()
        };

        // Prefer a worktree-resolved bun (respects user PATH / project
        // tooling); fall back to whatever's on the system PATH.
        let bun = worktree
            .which("bun")
            .unwrap_or_else(|| "bun".to_string());

        // The shim itself can run in `bun run <path>` form. Bun handles
        // .ts/.js entry points uniformly; the bundled file is .js.
        let arguments = vec!["run".to_string(), shim_path];

        // Use `cwd` from the user's debug config when present, otherwise the
        // worktree root. The shim itself does not care, but the spawned
        // debuggee inherits this if the launch config does not set its own.
        let cwd = parsed
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| Some(worktree.root_path()));

        Ok(DebugAdapterBinary {
            command: Some(bun),
            arguments,
            cwd,
            envs: vec![],
            connection: None,
            request_args: StartDebuggingRequestArguments {
                request,
                configuration: config.config,
            },
        })
    }

    fn dap_request_kind(
        &mut self,
        adapter_name: String,
        config: Value,
    ) -> Result<StartDebuggingRequestArgumentsRequest, String> {
        if adapter_name != ADAPTER_NAME {
            return Err(format!("Unknown adapter '{adapter_name}'"));
        }
        match config.get("request").and_then(Value::as_str) {
            Some("launch") => Ok(StartDebuggingRequestArgumentsRequest::Launch),
            Some("attach") => Ok(StartDebuggingRequestArgumentsRequest::Attach),
            Some(other) => Err(format!(
                "Bun debug config: unknown `request` value '{other}'; expected 'launch' or 'attach'"
            )),
            None => Err("Bun debug config: missing required `request` field".to_string()),
        }
    }

    fn dap_config_to_scenario(
        &mut self,
        config: DebugConfig,
    ) -> Result<DebugScenario, String> {
        let label = config.label.clone();

        let body = match config.request {
            DebugRequest::Launch(launch) => {
                let mut obj = serde_json::Map::new();
                obj.insert("request".to_string(), Value::String("launch".into()));
                obj.insert("program".to_string(), Value::String(launch.program));
                if !launch.args.is_empty() {
                    obj.insert(
                        "args".to_string(),
                        Value::Array(launch.args.into_iter().map(Value::String).collect()),
                    );
                }
                if let Some(cwd) = launch.cwd {
                    obj.insert("cwd".to_string(), Value::String(cwd));
                }
                if !launch.envs.is_empty() {
                    let env_obj = launch
                        .envs
                        .into_iter()
                        .map(|(k, v)| (k, Value::String(v)))
                        .collect();
                    obj.insert("env".to_string(), Value::Object(env_obj));
                }
                obj.insert("stopOnEntry".to_string(), Value::Bool(config.stop_on_entry.unwrap_or(false)));
                Value::Object(obj)
            }
            DebugRequest::Attach(attach) => {
                // Zed's Attach carries a process_id; Bun's adapter only knows
                // how to attach to a WebSocket inspector URL. We emit a
                // sensible default and let the user override `url` in the
                // raw config if it differs.
                let _ = attach;
                json!({
                    "request": "attach",
                    "url": "ws://127.0.0.1:6499/",
                    "stopOnEntry": config.stop_on_entry.unwrap_or(false),
                })
            }
        };

        Ok(DebugScenario {
            adapter: ADAPTER_NAME.to_string(),
            label,
            build: None,
            tcp_connection: None,
            config: body.to_string(),
        })
    }
}

register_extension!(BunDebug);
