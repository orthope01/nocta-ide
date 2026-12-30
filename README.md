<p align="center"><img src="public/logo-mark.svg" width="96" alt="Nocta"></p>
<h1 align="center">Nocta IDE</h1>
<p align="center">A dark, quiet code editor for Windows. Rust core, TypeScript interface.</p>

**Version 0.1.0.** The first version appeared in November 2026; this is the first public release.

## Features
- Editor with syntax highlighting, language servers, outline and problem list
- File tree, pinned tabs, sessions, project search and replace
- Terminal, run and debug, Git
- VSIX extensions, packages and sandbox
- GitHub Copilot (needs your own GitHub account; limits follow your plan)
- 15 icon packs, interface designer, four languages for the main menus

## Build
Requirements: Windows 10 or 11, Node.js LTS, Rust (MSVC), Visual Studio Build Tools, WebView2.

```
npm install
npm run tauri build
```

## Updates and icon packs
Set your repository in `src/repo.ts`. Publish a GitHub release tagged like `v0.1.1` and the app will offer the download.
Keep the `icon-packs` folder on the `packs` branch.

## History
See [CHANGELOG.md](CHANGELOG.md): from 0.0.4 to 0.1.0.

## License
[MIT](LICENSE). Third-party components: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Startup sound: CC0, see `src-tauri/sounds/LICENSE.txt`.

## Packs
Press F1 and choose "Theme", "Splash pack", "Loading pack", "Idle pack" or "Icon packs". Keep `splash-packs` and `icon-packs` on the `packs` branch of your repository, not on `main`.

## Releases
Attach the NSIS installer (`*-setup.exe` from `src-tauri/target/release/bundle/nsis`) to a GitHub release tagged like `v0.1.1`.

## Architecture
See [ARCHITECTURE.md](ARCHITECTURE.md).
