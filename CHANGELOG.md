# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-14

### Added

- `escrcpy_set_active_model` host tool to switch Escrcpy Copilot's active model among existing vendors/models without rewriting the rest of `config.json`.
- `mcpServerName`, `mcpReconnect` and `mcpReconnectAttempts` plugin config fields; device tools and system prompt now use the configured namespace (`mcp__<name>__*`).
- Cross-platform config path helper (`ESCRCPY_CONFIG_PATH`, Linux/macOS defaults) and explicit Windows-only error message in the bridge.
- `--check` mode for `bridge/launcher.mjs` (prints detected paths as JSON, exits non-zero when incomplete).
- Unit/integration test suite (`node --test`), GitHub Actions CI, MIT license, `.gitignore`, bilingual README, changelog.
- npm metadata: public package name `dsh-escrcpy`, `repository`, `homepage`, `bugs`, `license`, keywords and scripts.

### Changed

- Config writes use a unique temp file name per process/UUID before atomic rename.
- Re-importing a model keeps existing custom model names and token limits unless explicitly overridden; existing `maxSteps`/sessions are preserved.
- Credential YAML parser ignores nested lines under a ref key.
- Existing active model is kept when `setActive: false` and a valid active model is already configured.
- Patch manifest, locale metadata and package name aligned with `dsh-escrcpy`.

### Fixed

- Unique temp config file names prevent concurrent imports from colliding.
- `escrcpy_import_model` output no longer risks exposing undefined render fields; renderers are defensive.
- `readEscrcpyConfig` error messages include the config path.

## [0.1.0] - 2026-12-14

### Added

- Initial DSH Escrcpy plugin: `escrcpy_status`, `escrcpy_import_model`, system prompt guidance, and stdio MCP bridge to Escrcpy's bundled `madb` server via `@deepseek-ai/dsh-mcp-client`.
- Escrcpy root auto-detection (override, `ESCRCPY_HOME`, running process, install dirs, `%TEMP%` portable extraction).
- DeepSeek model import into Escrcpy Copilot's `config.json` `copilot` section with API key resolution from DSH credentials, `~/.dsh/.credentials.yaml`, or environment.
