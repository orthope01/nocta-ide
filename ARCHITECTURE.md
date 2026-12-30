# Architecture

Nocta IDE is a Tauri 2 application for Windows. The Rust side owns the disk, processes and network.
The TypeScript side owns the interface and never touches the system directly.

## Processes

| Process | Role |
|---|---|
| `nocta.exe` | Window host and every privileged operation |
| WebView2 | Interface: splash window and main window |
| `nocta-watchdog.exe` | Watches memory, hangs and crashes of the whole IDE, talks over stdin/stdout |
| Helpers | Terminal shell, language servers, Copilot, debug adapters |

## Layers

```
src/ (TypeScript)        interface, editor, panels, features
   | invoke() and events
src-tauri/src/ (Rust)    files, Git, terminal, downloads, settings, logs
   | pipes and HTTPS
tools, GitHub, Open VSX, package registries
```

## Startup
1. The splash window plays the intro.
2. `bootstrap.rs` checks `tools/` and downloads what is missing, verifying SHA-256.
3. `open_main` shows the main window and closes the splash.
4. The supervisor starts the watchdog and sends a heartbeat every second.

## Shutdown
`bye.ts` plays the exit frames while settings and the session are saved, then the watchdog receives `bye`.

## Rust modules
| Module | Responsibility |
|---|---|
| `main.rs` | Command registration and app lifecycle |
| `bootstrap.rs` | Required tools |
| `files.rs`, `project.rs`, `recovery.rs` | Safe writes, project walk and search, backups |
| `config.rs` | Settings folder and translations |
| `git.rs`, `term.rs`, `proc.rs` | Git, terminal, long-running servers |
| `ext.rs`, `net.rs`, `deps.rs` | Extensions, package search, project dependencies |
| `splash_pack.rs`, `update.rs` | Packs and application updates |
| `supervisor.rs`, `bin/nocta-watchdog.rs`, `logfile.rs` | Health and logs |
| `sandbox.rs`, `sound.rs` | Windows Sandbox, startup sound |

## Interface modules
| Area | Files |
|---|---|
| Entry points | `main.ts`, `splash.ts`, `bye.ts` |
| Documents | `files.ts`, `viewer.ts`, `layout.ts`, `problems.ts` |
| Code intelligence | `lsp.ts`, `rpc.ts`, `dap.ts`, `debug.ts`, `run.ts` |
| Panels | `search.ts`, `git.ts`, `terminal.ts`, `packages.ts`, `extensions.ts`, `env.ts` |
| Copilot | `copilot.ts`, `chat.ts`, `quota.ts` |
| Settings and look | `settings.ts`, `config.ts`, `packs-ui.ts`, `look/`, `i18n.ts`, `locales/` |
| Plug-in features | `features/` |

## Adding a feature
Create a file in `src/features/` and call `register()` from `registry.ts`. It loads by itself.
A new Rust command needs a `#[tauri::command]` function and one entry in `generate_handler!` in `main.rs`.

## Data on disk
All paths are next to the executable, with `%LOCALAPPDATA%\Nocta` used when that folder is read-only.

| Path | Content |
|---|---|
| `tools/` | Downloaded Node, Git, ripgrep, language tools |
| `settings/` | `settings.json`, `keys.json`, `design.json`, `session.json`, `snippets.json`, `user.css` |
| `settings/locales/` | Editable translations |
| `settings/packs/` | `animations/` and `icons/` |
| `settings/logs/` | `nocta.log`, `watchdog.log`, zip archives of full logs (10 MB each, last 10) |

## Rules
- Long work never runs on the UI thread.
- Every download is checked before use when a checksum exists. Icon packs have none yet.
- Text from the network or a project is inserted as plain text.
- Settings file names are validated: no paths, only `.json` and `.css`.
