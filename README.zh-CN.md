# dsh-escrcpy

[![CI](https://github.com/Prorejm/dsh-escrcpy/actions/workflows/ci.yml/badge.svg)](https://github.com/Prorejm/dsh-escrcpy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Prorejm/dsh-escrcpy)](LICENSE)

一个面向 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）的插件：通过 **Escrcpy 自带的 `madb` MCP 服务**操控 Android 设备，并管理 **Escrcpy Copilot** 的模型配置，同时不改动 Escrcpy 的其他设置。

> [English](README.md) | 简体中文

## 功能

- **通过 Escrcpy 操控设备** —— 使用 Escrcpy 内置的 Electron 运行时与 ADB/YADB 环境启动其自带的 `madb` MCP 服务，将设备控制工具以 `mcp__escrcpy__*` 暴露给 DSH（设备列表/信息、屏幕状态、截图、点击/滑动/文本输入/按键、UI 自动化、Shell、文件、应用、剪贴板等）。
- **Escrcpy Copilot 模型管理**
  - `escrcpy_status`：报告 Escrcpy 安装位置、`madb`/`adb`/`yadb` 路径、MCP 桥接状态，以及 Copilot 已配置厂商/模型的脱敏摘要（绝不返回 API Key）。
  - `escrcpy_import_model`：向 Escrcpy `config.json` 的 `copilot` 字段新增或更新指定 vendor + models，保留其他所有 Escrcpy 设置、vendor、model、session。默认导入 DeepSeek（`deepseek-flash`、`deepseek-v4-pro`），接口为 `https://api.deepseek.com/anthropic`。
  - `escrcpy_set_active_model`：在已配置的 vendor/model 之间切换当前模型。
- **Escrcpy 应用与状态查看**
  - `escrcpy_launch`：启动 Escrcpy 桌面程序（独立进程），用于需要图形界面而非仅用无头 MCP 桥接的场景。
  - `escrcpy_devices`：列出 Escrcpy 在 `config.json` 中记录的设备（序列号、型号、状态、分辨率）。
  - `escrcpy_copilot_sessions`：列出 Escrcpy 保存的 Copilot 会话（仅元数据，不含消息正文）。
- **更可靠的安装探测** —— 探测顺序：显式覆盖 → `ESCRCPY_HOME` → 缓存的根目录 → 运行中的 Escrcpy 进程 → 常见安装目录 → **磁盘根目录**（`D:\Escrcpy`）→ Windows 卸载注册表 → 桌面/开始菜单快捷方式 → `%TEMP%` 便携解压目录。探测结果缓存在 `~/.dsh/escrcpy-root.json`，后续调用可立即返回。
- **安全写入配置** —— 与 Electron Store 一致的 tab 缩进，唯一临时文件 + 原子重命名；工具结果不泄露 API Key；更新时保留已有模型的自定义名称与 token 限制。
- **系统提示词** —— 告知模型设备操控流程、坐标约定和安全边界。
- **提示词内置完整工具清单** —— 32 个 `madb` 工具按类别全部列出，模型无需额外探测即可知道可用能力。

## 环境要求

- Windows 10/11（桥接使用 `Escrcpy.exe` 作为 Electron-as-Node 运行时及 `resources/extra/win/...` 目录结构）。
- 已安装或正在运行 [Escrcpy](https://github.com/viarotel-org/escrcpy) 3.x（已在 Escrcpy 3.3.1 便携版上验证），需位于 `resources/extra/common/madb/index.mjs` 的 `madb` 服务。
- 支持 bundle/插件的 DeepSeek Harness（DSH）（已在 DSH 2.0.24 上验证；engines `dsh >= 0.2.2-rc.5`）。
- 已在 Escrcpy 中连接好的 Android 设备（USB 或无线 ADB）。
- 仅开发/测试需要 Node.js >= 20。

## 安装

在 DSH 中通过 `plugin_manager` 安装本地目录：

```jsonc
// plugin_manager 工具
{ "action": "install_bundle", "target": "D:\\path\\to\\dsh-escrcpy" }
```

或克隆后安装：

```bash
git clone https://github.com/Prorejm/dsh-escrcpy.git
cd dsh-escrcpy
```

然后把克隆目录作为 `plugin_manager` 的 `target`（`action: "install_bundle"`）。

安装后，bundle 会插入插件条目 `dsh-escrcpy` 并挂载 MCP 桥接。DSH 正在运行时新安装的 bundle 通常会热加载；替换已安装插件的 JavaScript 需要重启 DSH 宿主。

## 快速开始

直接问 DSH，或手动调用工具：

1. `escrcpy_status`：确认 Escrcpy、`madb`、`adb` 与 MCP 桥接已被探测到并连接成功。
2. `escrcpy_import_model`：向 Escrcpy Copilot 导入 DeepSeek（若 DSH 中已配置 `DEEPSEEK_API_KEY`，无需传 `apiKey`）。
3. `escrcpy_set_active_model`：切换到另一个已配置模型，例如 `deepseek-v4-pro`。
4. `mcp__escrcpy__device_list`、`mcp__escrcpy__device_info`、`mcp__escrcpy__get_screen_state (include_screenshot=true)`、`mcp__escrcpy__tap`、`mcp__escrcpy__app_start`、`mcp__escrcpy__ui_wait_for` 等。

示例指令：

- “用 Escrcpy 打开手机设置”
- “把 DeepSeek 模型导入 Escrcpy Copilot，并切到 deepseek-v4-pro”
- “截个图看看手机现在是什么界面”

## 宿主工具

| 工具 | 说明 |
| --- | --- |
| `escrcpy_status` | 探测 Escrcpy 并汇总 Copilot 配置与 MCP 桥接状态（API Key 脱敏）。可选 `escrcpyHome`、`configPath` 覆盖。 |
| `escrcpy_import_model` | 在 Escrcpy Copilot 中新增/更新 vendor 与 models，可设置 active 模型和 `maxSteps`。API Key 解析顺序：工具参数 → DSH 凭据 → `~/.dsh/.credentials.yaml` → 环境变量。 |
| `escrcpy_set_active_model` | 将 `active` 设为已存在的 `vendorName::modelId`，并校验两者存在。 |
| `escrcpy_launch` | 从探测到的安装目录启动 Escrcpy 桌面程序。可选 `escrcpyHome` 覆盖。 |
| `escrcpy_devices` | 列出 Escrcpy 在 `config.json` 中记录的设备（序列号、型号、状态、分辨率）。可选 `configPath` 覆盖。 |
| `escrcpy_copilot_sessions` | 列出 Escrcpy 保存的 Copilot 会话（仅元数据）。可选 `configPath` 覆盖。 |

## 设备工具（MCP）

插件把 Escrcpy 自带的 `madb` 服务挂载为 MCP 服务器 `escrcpy`（可通过 `mcpServerName` 修改），工具名为 `mcp__<mcpServerName>__<tool>`，例如：

`mcp__escrcpy__device_list`、`device_info`、`device_select`、`get_screen_state`、`screenshot`、`tap`、`swipe`、`long_press`、`drag`、`scroll`、`pinch`、`input_text`、`key_event`、`app_start`、`app_stop`、`app_list`、`app_install`、`app_uninstall`、`clipboard_get`、`clipboard_set`、`shell_exec`、`file_push`、`file_pull`、`file_list`、`ui_dump`、`ui_find_element`、`ui_tap`、`ui_wait_for`、`get_foreground_app`、`open_url`、`get_orientation`、`set_orientation`。

触摸坐标是屏幕尺寸的 `0.0–1.0` 比例。具体工具集合取决于已安装的 Escrcpy 版本。

## 配置

所有字段均有默认值，可在 DSH profile 的 `cordis.patch.yml` 中该插件行或插件设置界面修改。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `escrcpyHome` | `""` | 含 `Escrcpy.exe` 的目录。自动探测顺序：显式覆盖 → `ESCRCPY_HOME` → 缓存的根目录（`~/.dsh/escrcpy-root.json`）→ 运行中的 Escrcpy 进程 → 常见安装目录 → 磁盘根目录（`D:\Escrcpy`）→ Windows 卸载注册表 → 桌面/开始菜单快捷方式 → `%TEMP%` 便携解压目录。 |
| `configPath` | `""` | Escrcpy `config.json` 路径。默认 `%APPDATA%\escrcpy\config.json`（或 `$ESCRCPY_CONFIG_PATH`）。 |
| `vendorName` | `DeepSeek` | 要写入的 Copilot 厂商名 / `escrcpy_set_active_model` 的默认厂商。 |
| `baseUrl` | `https://api.deepseek.com/anthropic` | 模型接口地址。 |
| `apiType` | `messages` | `messages` / `responses` / `chat_completions` / `completions`。 |
| `credentialRef` | `DEEPSEEK_API_KEY` | 未传 `apiKey` 时解析的 DSH 凭据引用/环境变量名。 |
| `modelIds` | `["deepseek-flash","deepseek-v4-pro"]` | 默认导入的模型 id 列表。 |
| `madbSerial` | `""` | 传给 `madb` 的 `ANDROID_SERIAL`；单设备时留空即可。 |
| `mcpServerName` | `escrcpy` | MCP 服务器命名空间（`mcp__<name>__*`），1–32 位 `[A-Za-z0-9_-]`。 |
| `mcpReconnect` | `true` | 断线后自动重连 `madb` 桥接。 |
| `mcpReconnectAttempts` | `10` | 连续重连最大次数（1–100），超过后停止重连。 |

### API Key 解析顺序

`escrcpy_import_model`：

1. 工具参数 `apiKey`（会出现在工具调用记录中，非必要不要使用）
2. DSH credentials 服务（`credentials.resolve(credentialRef)`）
3. `~/.dsh/.credentials.yaml`（`refs:` 段）
4. 以 `credentialRef` 命名的环境变量
5. 都没有则报错

Key 会写入 Escrcpy 自己的 `config.json`（Escrcpy 要求如此）；`escrcpy_status` 和所有工具结果只报告是否已设置。

## 工作原理

```
DSH 宿主进程
 ├─ dsh-escrcpy (index.js) ── 宿主工具：escrcpy_status / escrcpy_import_model / escrcpy_set_active_model
 │                             escrcpy_launch / escrcpy_devices / escrcpy_copilot_sessions
 │    └─ @deepseek-ai/dsh-mcp-client (stdio)
 │         └─ bridge/launcher.mjs  ── 发现 Escrcpy 根目录
 │              └─ <Escrcpy>/Escrcpy.exe <Escrcpy>/resources/extra/common/madb/index.mjs
 │                   env: ELECTRON_RUN_AS_NODE=1, NODE_PATH, ADB_PATH, YADB_PATH
 └─ 设备工具：mcp__escrcpy__*  ── 与 Escrcpy 窗口共用同一套 ADB/YADB 栈
```

## 开发

```bash
npm test             # node --test（16 个单元/集成测试，仅依赖 Node 内置模块）
npm run check        # 对 index.js、lib/core.mjs、bridge/launcher.mjs 做语法检查
node bridge/launcher.mjs --check --home "D:\path\to\Escrcpy"
```

项目结构：

```
dsh-escrcpy/
  package.json          # DSH bundle 清单（dsh.bundle.patch）
  cordis.patch.yml      # 插入 dsh-escrcpy 插件行
  index.js              # 宿主插件：工具、系统提示词、MCP 挂载
  lib/core.mjs          # Escrcpy 探测、配置读写、模型导入（纯 Node）
  bridge/launcher.mjs   # stdio 桥接：用 Escrcpy 自带 Electron 启动 madb
  test/core.test.mjs    # 单元/集成测试
  locale/en.json, zh.json
  icon.svg              # DSH 面板图标
  assets/icon-180.png   # 插件市场列表图标（位图）
  assets/make_icon.py   # 按同一设计重新生成 PNG 图标
```

## 限制与安全提示

- 仅支持 Windows；暂不支持 Linux/macOS 的 Escrcpy 目录布局。
- 需要先安装/运行 Escrcpy 并在 Escrcpy 中连接并授权设备；插件不负责配置 ADB、无线调试或设备配对。
- 导入模型配置会把 API Key 写入 Escrcpy `config.json`（Escrcpy Copilot 的要求），请妥善保护该文件。
- 设备操作（`tap`、`app_install`、`shell_exec` 等）作用于真实设备。系统提示词会要求模型未获明确请求时避免破坏性操作；敏感操作请自行确认。
- 替换已安装插件的 JavaScript 后需要重启 DSH 宿主以加载新模块。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE) © 2026 Prorejm
