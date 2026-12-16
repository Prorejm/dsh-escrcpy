# dsh-escrcpy

[![CI](https://github.com/Prorejm/dsh-escrcpy/actions/workflows/ci.yml/badge.svg)](https://github.com/Prorejm/dsh-escrcpy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Prorejm/dsh-escrcpy)](LICENSE)

A [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin that lets DSH control an Android device through **Escrcpy's own bundled `madb` MCP server**, and manage model providers in **Escrcpy Copilot** without touching the rest of Escrcpy's settings.

> English | [简体中文](README.zh-CN.md)

## Features

- **Device control through Escrcpy** — starts Escrcpy's bundled `madb` MCP server with Escrcpy's embedded Electron runtime + ADB/YADB environment and exposes its tools to DSH as `mcp__escrcpy__*` (device list/info, screen state, screenshots, taps/swipes/text/keys, UI automation, shell, files, apps, clipboard…).
- **Copilot model management**
  - `escrcpy_status` — reports the Escrcpy installation, bundled `madb`/`adb`/`yadb` paths, MCP bridge status, and a key-free summary of Escrcpy Copilot's configured vendors/models/sessions-compatible settings.
  - `escrcpy_import_model` — upserts a vendor + models into the `copilot` section of Escrcpy's `config.json`; preserves every other setting, vendor, model and session. Defaults to DeepSeek (`deepseek-flash`, `deepseek-v4-pro`) on `https://api.deepseek.com/anthropic`.
  - `escrcpy_set_active_model` — switches the active model among already configured vendor/models.
- **Escrcpy app and state inspection**
  - `escrcpy_launch` — starts the Escrcpy desktop application (detached) when you want the GUI rather than only the headless MCP bridge.
  - `escrcpy_devices` — lists the devices Escrcpy recorded in `config.json`, with serial, model, last known status and screen size.
  - `escrcpy_copilot_sessions` — lists the Copilot conversation sessions Escrcpy stored (metadata only, no message bodies).
- **Reliable installation discovery** — finds Escrcpy through an explicit override → `ESCRCPY_HOME` → a cached root → the running Escrcpy process → known install folders → **drive roots** (`D:\Escrcpy`) → the Windows uninstall registry → desktop/start-menu shortcuts → `%TEMP%` portable extraction dirs. The resolved root is cached in `~/.dsh/escrcpy-root.json` so later calls start instantly.
- **Safe config writes** — tab-indented JSON, unique temp file + atomic rename, never prints API keys, preserves custom model names and token limits on update.
- **System prompt guidance** — teaches the model the complete device-control tool set, the coordinate convention and the safety boundaries.
- **Full device tool catalogue in the prompt** — all 32 `madb` tools are listed by group, so the model knows what it can reach without a discovery round-trip.

## Requirements

- Windows 10/11 (the Escrcpy bridge uses `Escrcpy.exe` as an Electron-as-Node runtime and the `resources/extra/win/...` layout).
- [Escrcpy](https://github.com/viarotel-org/escrcpy) 3.x installed or running (tested with Escrcpy 3.3.1 portable). Escrcpy must have its `madb` server at `resources/extra/common/madb/index.mjs`.
- DeepSeek Harness (DSH) with bundle/plugin support (tested with DSH 2.0.24; engines `dsh >= 0.2.2-rc.5`).
- An Android device already connected in Escrcpy (USB or wireless ADB).
- Node.js >= 20 only for development/tests.

## Installation

From a local checkout, in DSH:

```jsonc
// plugin_manager tool
{ "action": "install_bundle", "target": "D:\\path\\to\\dsh-escrcpy" }
```

Or clone and install:

```bash
git clone https://github.com/Prorejm/dsh-escrcpy.git
cd dsh-escrcpy
```

then pass the checkout directory as the `target` of `plugin_manager` with `action: "install_bundle"`.

After installing, the bundle adds the plugin entry `dsh-escrcpy` and mounts the MCP bridge. If DSH was already running, new bundles normally activate automatically; replacing an already-installed package's JavaScript requires restarting DSH.

## Quick start

Ask DSH, or call the tools directly:

1. `escrcpy_status` — confirm Escrcpy, `madb`, `adb` and the MCP bridge are detected/connected.
2. `escrcpy_import_model` — import DeepSeek into Escrcpy Copilot (no `apiKey` argument needed if `DEEPSEEK_API_KEY` is configured in DSH).
3. `escrcpy_set_active_model` — switch to another configured model, e.g. `deepseek-v4-pro`.
4. `mcp__escrcpy__device_list`, `mcp__escrcpy__device_info`, `mcp__escrcpy__get_screen_state (include_screenshot=true)`, `mcp__escrcpy__tap`, `mcp__escrcpy__app_start`, `mcp__escrcpy__ui_wait_for`, …

Example prompts:

- “用 Escrcpy 打开手机设置” / “Open Settings on my phone through Escrcpy”
- “把 DeepSeek 模型导入 Escrcpy Copilot，并切到 deepseek-v4-pro”
- “截个图看看手机现在是什么界面”

## Host tools

| Tool | Description |
| --- | --- |
| `escrcpy_status` | Locate Escrcpy and summarize Copilot config + MCP bridge status (API keys masked). Optional `escrcpyHome`, `configPath` overrides. |
| `escrcpy_import_model` | Upsert a vendor and models in Escrcpy Copilot; optionally set active model / `maxSteps`. Resolves the API key from tool argument → DSH credentials → `~/.dsh/.credentials.yaml` → environment. |
| `escrcpy_set_active_model` | Set `active` to an existing `vendorName::modelId`; validates both exist. |
| `escrcpy_launch` | Start the Escrcpy desktop application from the detected installation. Optional `escrcpyHome` override. |
| `escrcpy_devices` | List the devices Escrcpy recorded in `config.json` (serial, model, status, screen size). Optional `configPath` override. |
| `escrcpy_copilot_sessions` | List the Copilot conversation sessions Escrcpy stored (metadata only). Optional `configPath` override. |

## Device tools (MCP)

The plugin mounts Escrcpy's bundled `madb` server as the MCP server `escrcpy` (configurable via `mcpServerName`). Tool names are `mcp__<mcpServerName>__<tool>`, e.g.:

`mcp__escrcpy__device_list`, `device_info`, `device_select`, `get_screen_state`, `screenshot`, `tap`, `swipe`, `long_press`, `drag`, `scroll`, `pinch`, `input_text`, `key_event`, `app_start`, `app_stop`, `app_list`, `app_install`, `app_uninstall`, `clipboard_get`, `clipboard_set`, `shell_exec`, `file_push`, `file_pull`, `file_list`, `ui_dump`, `ui_find_element`, `ui_tap`, `ui_wait_for`, `get_foreground_app`, `open_url`, `get_orientation`, `set_orientation`.

Touch coordinates are fractions `0.0–1.0` of the screen size. The exact tool set is determined by the Escrcpy version installed.

## Configuration

All fields have defaults; edit the plugin row in the DSH profile's `cordis.patch.yml` or the plugin settings UI.

| Field | Default | Description |
| --- | --- | --- |
| `escrcpyHome` | `""` | Directory containing `Escrcpy.exe`. Auto-detected from explicit override → `ESCRCPY_HOME` → cached root (`~/.dsh/escrcpy-root.json`) → running Escrcpy process → common install dirs → drive roots (`D:\Escrcpy`) → Windows uninstall registry → desktop/start-menu shortcuts → `%TEMP%` portable extraction dirs. |
| `configPath` | `""` | Escrcpy `config.json` path. Default `%APPDATA%\escrcpy\config.json` (or `$ESCRCPY_CONFIG_PATH`). |
| `vendorName` | `DeepSeek` | Copilot vendor name to upsert / default for `escrcpy_set_active_model`. |
| `baseUrl` | `https://api.deepseek.com/anthropic` | Model API base URL. |
| `apiType` | `messages` | `messages` / `responses` / `chat_completions` / `completions`. |
| `credentialRef` | `DEEPSEEK_API_KEY` | DSH credential ref / env var resolved when `apiKey` is omitted. |
| `modelIds` | `["deepseek-flash","deepseek-v4-pro"]` | Default model ids to import. |
| `madbSerial` | `""` | Optional `ANDROID_SERIAL` passed to the `madb` server. Leave empty for single-device auto-select. |
| `mcpServerName` | `escrcpy` | MCP server namespace (`mcp__<name>__*`), 1–32 chars `[A-Za-z0-9_-]`. |
| `mcpReconnect` | `true` | Reconnect the `madb` bridge automatically. |
| `mcpReconnectAttempts` | `10` | Max consecutive reconnect attempts (1–100) before the bridge gives up. |

### API key resolution order

For `escrcpy_import_model`:

1. `apiKey` tool argument (visible in tool-call logs — avoid unless necessary)
2. DSH credentials service (`credentials.resolve(credentialRef)`)
3. `~/.dsh/.credentials.yaml` (`refs:` section)
4. Environment variable named by `credentialRef`
5. Error if none found

The key is written to Escrcpy's own `config.json` (Escrcpy requires this); `escrcpy_status` and all tool results only report whether a key is set.

## How it works

```
DSH host process
 ├─ dsh-escrcpy (index.js) ── host tools: escrcpy_status / escrcpy_import_model / escrcpy_set_active_model
 │                             escrcpy_launch / escrcpy_devices / escrcpy_copilot_sessions
 │    └─ @deepseek-ai/dsh-mcp-client (stdio)
 │         └─ bridge/launcher.mjs  ── discovers Escrcpy root
 │              └─ <Escrcpy>/Escrcpy.exe <Escrcpy>/resources/extra/common/madb/index.mjs
 │                   env: ELECTRON_RUN_AS_NODE=1, NODE_PATH, ADB_PATH, YADB_PATH
 └─ device tools: mcp__escrcpy__*  ── same ADB/YADB stack as the Escrcpy window
```

## Development

```bash
npm test             # node --test (16 unit/integration tests, pure Node built-ins)
npm run check        # node --check for index.js, lib/core.mjs, bridge/launcher.mjs
node bridge/launcher.mjs --check --home "D:\path\to\Escrcpy"
```

Project layout:

```
dsh-escrcpy/
  package.json          # DSH bundle manifest (dsh.bundle.patch)
  cordis.patch.yml      # inserts the dsh-escrcpy plugin row
  index.js              # host plugin: tools, system prompt, MCP mount
  lib/core.mjs          # Escrcpy discovery, config read/write, model import (pure Node)
  bridge/launcher.mjs   # stdio bridge booting Escrcpy's madb with Escrcpy's Electron
  test/core.test.mjs    # unit/integration tests
  locale/en.json, zh.json
  icon.svg              # DSH panel icon
  assets/icon-180.png   # marketplace listing icon (raster)
  assets/make_icon.py   # regenerates the PNG icons from the same design
```

## Limitations & security notes

- Windows only; Linux/macOS Escrcpy layouts are not supported yet.
- Escrcpy must be installed/running and the device connected/authorized in Escrcpy; the plugin does not set up ADB, wireless debugging or device pairing.
- Importing model config writes the API key into Escrcpy `config.json` (required by Escrcpy Copilot); protect that file.
- Device actions (`tap`, `app_install`, `shell_exec`, …) act on the real device. DSH's system prompt guidance asks the model to avoid destructive actions unless explicitly requested; review sensitive actions.
- Replacing the installed plugin's JavaScript requires restarting the DSH host to load the new modules.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Prorejm
