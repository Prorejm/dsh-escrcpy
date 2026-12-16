/**
 * DSH Escrcpy plugin.
 *
 * Capabilities:
 *   1. Host tools:
 *      - `escrcpy_status`: locate Escrcpy, its bundled madb/adb, and summarize
 *        Escrcpy Copilot's model configuration without exposing API keys.
 *      - `escrcpy_import_model`: upsert a model provider in Escrcpy Copilot's
 *        `copilot` config section while preserving all other settings.
 *      - `escrcpy_set_active_model`: switch the active Copilot model among
 *        already-configured vendors/models.
 *   2. A stdio MCP bridge to Escrcpy's bundled `madb` server, mounted through
 *      `@deepseek-ai/dsh-mcp-client`. Device tools appear as
 *      `mcp__<mcpServerName>__<tool>` (default `mcp__escrcpy__*`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineTool } from '@deepseek-ai/dsh-tools';
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
import { connectionStatusOf } from '@deepseek-ai/dsh-mcp-client';
import z from '@deepseek-ai/schemastery';
import {
  API_TYPES,
  DEFAULT_MODEL_IDS,
  escrcpyConfigPath,
  escrcpyPaths,
  findEscrcpyRoot,
  importCopilotModel,
  launchEscrcpy,
  listCopilotSessions,
  listKnownDevices,
  normalizeMcpServerName,
  readDshCredential,
  readEscrcpyConfig,
  setActiveModel,
  summarizeCopilot,
} from './lib/core.mjs';

export const name = 'dsh-escrcpy';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  escrcpyHome: z.string().default('').description('Escrcpy installation directory (the folder containing Escrcpy.exe). Leave empty to auto-detect the running or installed Escrcpy.'),
  configPath: z.string().default('').description('Escrcpy config.json path. Leave empty for %APPDATA%\\escrcpy\\config.json (or $XDG_CONFIG_HOME/escrcpy/config.json on Linux).'),
  vendorName: z.string().default('DeepSeek').description('Default vendor name written to Escrcpy Copilot.'),
  baseUrl: z.string().default('https://api.deepseek.com/anthropic').description('Default model base URL written to Escrcpy Copilot.'),
  apiType: z.string().default('messages').description('Default apiType: messages, responses, chat_completions, or completions.'),
  credentialRef: z.string().default('DEEPSEEK_API_KEY').description('DSH credential ref (or environment variable) that supplies the API key when none is passed as a tool argument.'),
  modelIds: z.array(z.string()).default([...DEFAULT_MODEL_IDS]).description('Default model ids imported into Escrcpy Copilot.'),
  madbSerial: z.string().default('').description('Optional Android device serial passed as ANDROID_SERIAL to the madb server. Leave empty to auto-select the single connected device.'),
  mcpServerName: z.string().default('escrcpy').description('MCP server namespace for the device tools (mcp__<name>__*). 1-32 letters, digits, "_" or "-".'),
  mcpReconnect: z.boolean().default(true).description('Reconnect the madb MCP bridge automatically after a disconnect.'),
  mcpReconnectAttempts: z.number().default(10).description('Maximum consecutive reconnect attempts before the bridge gives up (1-100).'),
});

const VERSION = '0.3.0';
const LAUNCHER_PATH = fileURLToPath(new URL('./bridge/launcher.mjs', import.meta.url));

/**
 * Every tool the bundled madb MCP server exposes, grouped by purpose.
 *
 * The list mirrors the server's own `tools/list` output, so the agent knows
 * what it can reach without a discovery round-trip.
 */
const MADB_TOOL_GROUPS = Object.freeze([
  {
    title: 'Discovery and status',
    tools: [
      ['device_list', 'List connected devices with serial, state and model.'],
      ['device_info', 'Detailed hardware/software info of one device.'],
      ['device_select', 'Choose the default target device for later calls.'],
      ['get_screen_state', 'Foreground app, screen size and interactive elements.'],
      ['get_foreground_app', 'Package and activity of the visible app.'],
      ['get_orientation', 'Current display orientation and rotation settings.'],
      ['screenshot', 'Capture the screen as an image.'],
    ],
  },
  {
    title: 'Input and gestures',
    tools: [
      ['tap', 'Tap at a point (fractions of the screen).'],
      ['swipe', 'Swipe between two points.'],
      ['long_press', 'Press and hold at a point.'],
      ['drag', 'Press, move and release.'],
      ['scroll', 'Scroll at a point; positive scrolls down.'],
      ['pinch', 'Two-finger zoom in or out.'],
      ['key_event', 'Send a key by name (HOME, BACK, ENTER, DPAD_*, ...).'],
      ['input_text', 'Type Unicode text into the focused field.'],
    ],
  },
  {
    title: 'UI semantics',
    tools: [
      ['ui_dump', 'Dump the accessibility hierarchy (XML or JSON).'],
      ['ui_find_element', 'Search the hierarchy by text, resource id, class or description.'],
      ['ui_tap', 'Find an element and tap it atomically.'],
      ['ui_wait_for', 'Poll the hierarchy until an element appears.'],
    ],
  },
  {
    title: 'Apps, shell and files',
    tools: [
      ['app_start', 'Launch an app by package (optionally with an activity).'],
      ['app_stop', 'Force-stop an app.'],
      ['app_list', 'List installed apps, filtered by system or third-party.'],
      ['app_install', 'Install an APK from the host machine.'],
      ['app_uninstall', 'Uninstall a third-party app.'],
      ['shell_exec', 'Run a shell command through ADB (output truncated).'],
      ['file_push', 'Copy a host file to the device.'],
      ['file_pull', 'Copy a device file to the host.'],
      ['file_list', 'List a directory on the device.'],
      ['clipboard_get', 'Read the device clipboard.'],
      ['clipboard_set', 'Write the device clipboard.'],
      ['open_url', 'Open a URL or deep link in the device browser.'],
    ],
  },
  {
    title: 'Screen orientation',
    tools: [
      ['set_orientation', 'Lock the screen to portrait, landscape or reverse.'],
    ],
  },
]);

function buildDevicePrompt(serverName) {
  const prefix = `mcp__${serverName}__`;
  const toolLines = MADB_TOOL_GROUPS
    .map((group) => {
      const items = group.tools
        .map(([tool, description]) => `- \`${prefix}${tool}\`: ${description}`)
        .join('\n');
      return `**${group.title}**\n${items}`;
    })
    .join('\n\n');

  return [
    '## Escrcpy Android device control',
    '',
    `You have an MCP server named "${serverName}" that exposes Escrcpy's bundled madb Android device-control tools.`,
    `The tools are named \`${prefix}<tool>\`.`,
    '',
    '### Available tools',
    '',
    toolLines,
    '',
    '### Rules',
    '',
    '1. The connected Android device is controlled through the same local Escrcpy/ADB stack the user sees on screen. Tools work on the active device; if several devices are attached, call `device_list` and then `device_select` rather than guessing.',
    '2. Touch coordinates (`tap`, `swipe`, `long_press`, `drag`, `scroll`, `pinch`) are fractions from 0 to 1 of the screen size, with (0,0) at the top-left. `get_screen_state` elements report their bounds in device pixels; convert before tapping.',
    '3. Prefer semantic/UI tools (`ui_dump`, `ui_find_element`, `ui_tap`, `ui_wait_for`, `get_foreground_app`) over blind coordinate taps. Prefer `input_text` over shell-based typing so Unicode works.',
    '4. `app_install`, `app_uninstall`, `app_stop`, `clipboard_set`, `set_orientation` and `shell_exec` change the device. Do not run them, and do not run destructive shell commands, unless the user explicitly asks. Read `shell_exec` output carefully before continuing.',
    '5. Report what actually happened on the device. If a tool is unavailable or the device is disconnected, say so plainly and check `escrcpy_status`.',
    '',
    '### Configuration tools',
    '',
    '- `escrcpy_status`: detected Escrcpy installation, bundled madb/adb paths, and a key-free summary of Escrcpy Copilot\'s model configuration.',
    '- `escrcpy_launch`: start the Escrcpy desktop application when it is not running.',
    '- `escrcpy_devices`: list the devices Escrcpy has recorded, with their last known state.',
    '- `escrcpy_copilot_sessions`: list the Copilot conversation sessions Escrcpy stored.',
    '- `escrcpy_import_model`: import a model provider (DeepSeek by default) into Escrcpy\'s `copilot` config section while preserving all other Escrcpy settings.',
    '- `escrcpy_set_active_model`: switch the active Copilot model among already-configured vendors and models.',
  ].join('\n');
}

const IMPORT_HINT = 'Escrcpy Copilot watches config.json and refreshes automatically when already open; '
  + 'if it was closed, start Escrcpy and open Copilot. Verify with escrcpy_status.';

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeTextList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  const list = value.map((entry) => asTrimmedString(entry)).filter(Boolean);
  return list.length > 0 ? [...new Set(list)] : [...fallback];
}

function normalizeConfig(config) {
  const raw = config && typeof config === 'object' ? config : {};
  let reconnectAttempts = Number(raw.mcpReconnectAttempts);
  if (!Number.isFinite(reconnectAttempts) || reconnectAttempts < 1) reconnectAttempts = 10;
  reconnectAttempts = Math.min(100, Math.trunc(reconnectAttempts));
  return {
    escrcpyHome: asTrimmedString(raw.escrcpyHome),
    configPath: asTrimmedString(raw.configPath),
    vendorName: asTrimmedString(raw.vendorName) || 'DeepSeek',
    baseUrl: asTrimmedString(raw.baseUrl) || 'https://api.deepseek.com/anthropic',
    apiType: asTrimmedString(raw.apiType) || 'messages',
    credentialRef: asTrimmedString(raw.credentialRef) || 'DEEPSEEK_API_KEY',
    modelIds: normalizeTextList(raw.modelIds, DEFAULT_MODEL_IDS),
    madbSerial: asTrimmedString(raw.madbSerial),
    mcpServerName: asTrimmedString(raw.mcpServerName) || 'escrcpy',
    mcpReconnect: raw.mcpReconnect !== false,
    mcpReconnectAttempts: reconnectAttempts,
  };
}

function renderStatus(_args, value) {
  const lines = [];
  lines.push(`DSH Escrcpy plugin ${value.plugin.version}`);
  if (!value.escrcpy.found) {
    lines.push('Escrcpy installation: NOT FOUND. Start Escrcpy on Windows, or set escrcpyHome in the plugin config (or ESCRCPY_HOME).');
  } else {
    lines.push(`Escrcpy installation: ${value.escrcpy.root}`);
    lines.push(`  Escrcpy.exe: ${value.escrcpy.executableExists ? 'present' : 'MISSING'} (${value.escrcpy.executable})`);
    lines.push(`  madb MCP server: ${value.escrcpy.madbServer?.exist ? 'present' : 'MISSING'} (${value.escrcpy.madbServer?.path ?? 'n/a'})`);
    lines.push(`  adb: ${value.escrcpy.adb?.exists ? 'present' : 'MISSING'}${value.escrcpy.yadb ? `; yadb: ${value.escrcpy.yadb.exists ? 'present' : 'MISSING'}` : ''}`);
  }
  lines.push(`Escrcpy config: ${value.copilotConfig.exists ? 'found' : 'missing'} (${value.copilotConfig.path})`);
  if (value.copilotConfig.exists) {
    const copilot = value.copilotConfig;
    lines.push(`Active model: ${copilot.active ?? '(none)'}${copilot.active ? ` (resolved: ${copilot.activeResolved ? 'yes' : 'NO'})` : ''}`);
    lines.push(`Configured: ${copilot.configured ? 'yes' : 'no'}; maxSteps=${copilot.maxSteps}`);
    if (copilot.vendors.length === 0) {
      lines.push('Vendors: none');
    } else {
      for (const vendor of copilot.vendors) {
        const kind = vendor.isBuiltin ? 'builtin' : (vendor.vendor || 'custom');
        lines.push(`Vendor "${vendor.name}" (${kind}, apiType=${vendor.apiType}, apiKey=${vendor.apiKeyConfigured ? 'set' : 'missing'}):`);
        if (vendor.models.length === 0) lines.push('  (no models)');
        for (const model of vendor.models) {
          lines.push(`  - ${model.id}${model.name && model.name !== model.id ? ` (${model.name})` : ''} -> ${model.url || '(no url)'}`);
        }
      }
    }
  }
  if (value.mcp) {
    lines.push(`Escrcpy MCP bridge: serverName=${value.mcp.serverName}, tools=mcp__${value.mcp.serverName}__*${value.mcp.mounted === false ? ' (NOT MOUNTED)' : ''}`);
    if (value.mcp.status) {
      const status = value.mcp.status;
      lines.push(`  status: ${status.state ?? 'unknown'}${status.reason ? ` (${status.reason})` : ''}${status.lastError ? ` - ${String(status.lastError).split('\n')[0].slice(0, 300)}` : ''}`);
    }
    if (value.mcp.error) lines.push(`  error: ${value.mcp.error}`);
  }
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderImport(_args, value) {
  const lines = [];
  lines.push(value.ok ? 'Escrcpy Copilot model configuration updated.' : 'Escrcpy Copilot import failed.');
  lines.push(`Config file: ${value.configPath}`);
  lines.push(`Vendor: ${value.vendorName} (${value.addedVendor ? 'added' : 'updated'}), apiType=${value.vendor?.apiType ?? 'n/a'}, apiKey saved=${value.vendor?.apiKeyConfigured ? 'yes' : 'no'}`);
  if (value.addedModels.length > 0) lines.push(`Models added: ${value.addedModels.join(', ')}`);
  if (value.updatedModels.length > 0) lines.push(`Models updated: ${value.updatedModels.join(', ')}`);
  for (const model of value.models ?? []) {
    lines.push(`  - ${model.id} (${model.name}) -> ${model.url}`);
  }
  lines.push(`Active model: ${value.activeModel ?? '(none)'} (resolved: ${value.activeModelResolved ? 'yes' : 'NO'})`);
  if (value.apiKeySource) lines.push(`API key source: ${value.apiKeySource}`);
  if (value.hint) lines.push(value.hint);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderSetActive(_args, value) {
  const lines = [];
  lines.push('Escrcpy Copilot active model updated.');
  lines.push(`Config file: ${value.configPath}`);
  lines.push(`Active model: ${value.activeModel} (resolved: ${value.activeModelResolved ? 'yes' : 'NO'})`);
  lines.push(`Vendor: ${value.vendor?.name ?? value.vendorName} (apiType=${value.vendor?.apiType ?? 'n/a'}, apiKey saved=${value.vendor?.apiKeyConfigured ? 'yes' : 'no'})`);
  for (const model of value.vendor?.models ?? []) {
    lines.push(`  - ${model.id} (${model.name}) -> ${model.url}`);
  }
  lines.push('Escrcpy Copilot watches config.json and refreshes automatically when already open.');
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderLaunch(_args, value) {
  const lines = [];
  lines.push(value.ok ? 'Escrcpy started.' : 'Escrcpy could not be started.');
  lines.push(`Executable: ${value.exe}`);
  if (value.pid) lines.push(`Process id: ${value.pid}`);
  if (value.hint) lines.push(value.hint);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderDevices(_args, value) {
  const lines = [];
  lines.push(`Escrcpy config: ${value.configPath}`);
  lines.push(`Known devices: ${value.devices.length}`);
  if (value.devices.length === 0) {
    lines.push('(no devices recorded yet; connect a device with USB debugging enabled)');
  }
  for (const device of value.devices) {
    const size = device.screenWidth && device.screenHeight ? `${device.screenWidth}x${device.screenHeight}` : 'unknown size';
    lines.push(`- ${device.serial}${device.name ? ` (${device.name})` : ''}: ${device.status || 'unknown'}${device.wifi ? ' wifi' : ''}, ${size}`);
  }
  if (value.hint) lines.push(value.hint);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderSessions(_args, value) {
  const lines = [];
  lines.push(`Escrcpy config: ${value.configPath}`);
  lines.push(`Copilot sessions: ${value.sessions.length}`);
  if (value.sessions.length === 0) lines.push('(no Copilot session stored yet)');
  for (const session of value.sessions) {
    const title = session.title ? ` "${session.title}"` : '';
    lines.push(`- ${session.serial}${title}: ${session.messageCount} message(s)${session.updatedAt ? `, updated ${session.updatedAt}` : ''}`);
  }
  if (value.hint) lines.push(value.hint);
  return [{ type: 'text', text: lines.join('\n') }];
}

/**
 * Resolve the API key to write: explicit tool argument, then DSH credential
 * service, then ~/.dsh/.credentials.yaml, then the environment.
 */
async function resolveApiKey(ctx, input, cfg, logger) {
  let apiKey = asTrimmedString(input.apiKey);
  let apiKeySource = apiKey ? 'tool argument' : '';
  const refName = asTrimmedString(input.credentialRef) || cfg.credentialRef;

  if (!apiKey) {
    let credentials;
    try {
      credentials = ctx.get?.('credentials');
    } catch {
      credentials = undefined;
    }
    if (credentials && typeof credentials.resolve === 'function') {
      try {
        const hit = await credentials.resolve(refName);
        if (hit && typeof hit.value === 'string' && hit.value.trim()) {
          apiKey = hit.value.trim();
          apiKeySource = `DSH credential store (${refName})`;
        }
      } catch (error) {
        logger.warn?.(`escrcpy: credential resolve failed for ${refName}: ${error?.message ?? error}`);
      }
    }
    if (!apiKey) {
      const fromFile = readDshCredential(refName);
      if (fromFile) {
        apiKey = fromFile;
        apiKeySource = '~/.dsh/.credentials.yaml';
      }
    }
    if (!apiKey) {
      const fromEnv = process.env[refName];
      if (typeof fromEnv === 'string' && fromEnv.trim()) {
        apiKey = fromEnv.trim();
        apiKeySource = `environment (${refName})`;
      }
    }
  }
  if (!apiKey) {
    throw new Error(
      `No API key available for credential ref "${refName}". Configure it in DSH Settings / credentials, set it in ~/.dsh/.credentials.yaml, `
      + 'or pass the apiKey argument explicitly.',
    );
  }
  return { apiKey, apiKeySource };
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config
 */
export function apply(ctx, config) {
  const cfg = normalizeConfig(config);
  const logger = ctx.logger?.('dsh-escrcpy') ?? console;

  try {
    cfg.mcpServerName = normalizeMcpServerName(cfg.mcpServerName);
  } catch (error) {
    logger.warn?.(`escrcpy: invalid mcpServerName (${error?.message ?? error}); using "escrcpy"`);
    cfg.mcpServerName = 'escrcpy';
  }

  const devicePrompt = buildDevicePrompt(cfg.mcpServerName);
  let rootCache = { override: null, root: '', expires: 0 };

  function resolveConfigPath(override) {
    const explicit = asTrimmedString(override);
    if (explicit) return path.resolve(explicit);
    if (cfg.configPath) return path.resolve(cfg.configPath);
    return escrcpyConfigPath();
  }

  function discoverRoot(override = '', includeProcess = true) {
    const effective = asTrimmedString(override) || cfg.escrcpyHome;
    const now = Date.now();
    if (
      rootCache.root
      && rootCache.override === effective
      && rootCache.expires > now
    ) {
      return rootCache.root;
    }
    const root = findEscrcpyRoot({ override: effective, includeProcess, timeoutMs: 8000 });
    rootCache = { override: effective, root, expires: now + (root ? 15000 : 2000) };
    return root;
  }

  // ---- Escrcpy's bundled madb MCP server --------------------------------
  let mcpHandle;
  let mcpMountError = '';
  try {
    const args = [LAUNCHER_PATH];
    if (cfg.escrcpyHome) args.push('--home', cfg.escrcpyHome);
    if (cfg.madbSerial) args.push('--serial', cfg.madbSerial);
    mcpHandle = ctx.plugin(McpClient, {
      serverName: cfg.mcpServerName,
      transport: 'stdio',
      command: process.execPath,
      args,
      env: {},
      cwd: '',
      toolCallTimeoutMs: 60000,
      startupTimeoutMs: 30000,
      closeTimeoutMs: 5000,
      expandTemplates: false,
      failOnStartupError: false,
      maxInstructionBytes: 32768,
      reconnect: {
        enabled: cfg.mcpReconnect,
        initialDelayMs: 500,
        maxDelayMs: 30000,
        maxAttempts: cfg.mcpReconnectAttempts,
      },
    });
    if (mcpHandle && typeof mcpHandle.await === 'function') {
      Promise.resolve(mcpHandle.await()).catch((error) => {
        mcpMountError = String(error?.message ?? error);
        logger.warn?.(`escrcpy MCP bridge failed: ${mcpMountError}`);
      });
    }
  } catch (error) {
    mcpMountError = String(error?.message ?? error);
    logger.warn?.(`escrcpy MCP bridge could not be mounted: ${mcpMountError}`);
  }

  function currentMcpStatus() {
    let mounted = false;
    let status = null;
    try {
      if (mcpHandle) {
        mounted = true;
        const cell = connectionStatusOf(mcpHandle);
        const value = cell?.current?.();
        if (value !== undefined) status = JSON.parse(JSON.stringify(value));
      }
    } catch {
      // Status is diagnostic only.
    }
    const result = { serverName: cfg.mcpServerName, mounted, status };
    if (mcpMountError) result.error = mcpMountError;
    return result;
  }

  // ---- host tool: status ------------------------------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_status',
      description:
        'Report whether Escrcpy is installed or running, where its bundled madb MCP server and adb live, and the Escrcpy Copilot model configuration (API keys masked). '
        + 'Use before Escrcpy device control or when the mcp__<serverName>__* device tools are missing.',
      parameters: {
        escrcpyHome: {
          type: 'string',
          description: 'Optional Escrcpy installation directory override for this call (folder containing Escrcpy.exe).',
        },
        configPath: {
          type: 'string',
          description: 'Optional Escrcpy config.json path override for this call.',
        },
      },
      output: {
        schema: { type: 'json' },
        render: renderStatus,
      },
      async execute(args) {
        const root = discoverRoot(args?.escrcpyHome ?? '');
        const configPath = resolveConfigPath(args?.configPath ?? '');
        const { exists, config } = readEscrcpyConfig(configPath);
        const paths = root ? escrcpyPaths(root) : null;
        const copilot = summarizeCopilot(config.copilot);
        return {
          ok: true,
          plugin: { name, version: VERSION },
          escrcpy: {
            found: Boolean(root),
            root: root || null,
            executable: paths?.appExe ?? null,
            executableExists: paths ? fs.existsSync(paths.appExe) : false,
            madbServer: paths ? { path: paths.madbPath, exist: fs.existsSync(paths.madbPath) } : { path: null, exist: false },
            adb: paths ? { path: paths.adbPath, exists: fs.existsSync(paths.adbPath) } : { path: null, exists: false },
            yadb: paths ? { path: paths.yadbPath, exists: fs.existsSync(paths.yadbPath) } : { path: null, exists: false },
          },
          copilotConfig: {
            path: configPath,
            exists,
            configured: copilot.configured,
            active: copilot.active,
            activeResolved: copilot.activeResolved,
            maxSteps: copilot.maxSteps,
            vendors: copilot.vendors,
          },
          mcp: currentMcpStatus(),
        };
      },
    }));
  });

  // ---- host tool: import model configuration ----------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_import_model',
      description:
        "Import or update a model provider in Escrcpy Copilot's config.json `copilot` section (for example DeepSeek), preserving all other Escrcpy settings, vendors, models and sessions. "
        + 'By default adds DeepSeek models deepseek-flash and deepseek-v4-pro on the Anthropic-compatible endpoint https://api.deepseek.com/anthropic and selects `DeepSeek::deepseek-flash`. '
        + 'The API key is taken from the apiKey argument, else the DSH credential ref (default DEEPSEEK_API_KEY, resolved through DSH credentials, ~/.dsh/.credentials.yaml, or the environment). '
        + 'Never print the key back; the tool reports only whether it was saved.',
      parameters: {
        vendorName: { type: 'string', description: 'Vendor name to upsert in Escrcpy Copilot (default from plugin config: DeepSeek).' },
        apiKey: { type: 'string', description: 'API key to write. Prefer omitting it so the DSH credential store supplies the key; if given, do not repeat it in your reply.' },
        credentialRef: { type: 'string', description: 'DSH credential ref to resolve when apiKey is omitted (default DEEPSEEK_API_KEY).' },
        modelIds: { type: 'array', items: { type: 'string' }, description: 'Model ids to add or update (default config: deepseek-flash, deepseek-v4-pro).' },
        baseUrl: { type: 'string', description: 'Model base URL (default https://api.deepseek.com/anthropic).' },
        apiType: { type: 'string', description: `API style: ${API_TYPES.join(', ')} (default messages).` },
        vendor: { type: 'string', description: 'Provider label stored as vendor.vendor when creating a vendor (default Custom).' },
        maxInputTokens: { type: 'number', description: 'Optional maxInputTokens override for the imported models.' },
        maxOutputTokens: { type: 'number', description: 'Optional maxOutputTokens override for the imported models.' },
        maxSteps: { type: 'number', description: 'Optional Copilot maxSteps (default keeps the existing value or 500).' },
        setActive: { type: 'boolean', description: 'Select the first imported model as active after import (default true). Set false to keep the current active model.' },
        configPath: { type: 'string', description: 'Optional Escrcpy config.json path override for this call.' },
      },
      output: {
        schema: { type: 'json' },
        render: renderImport,
      },
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {};
        const { apiKey, apiKeySource } = await resolveApiKey(ctx, input, cfg, logger);
        const modelIds = Array.isArray(input.modelIds) && input.modelIds.length > 0
          ? input.modelIds
          : cfg.modelIds;
        const result = importCopilotModel({
          configPath: resolveConfigPath(input.configPath),
          vendorName: asTrimmedString(input.vendorName) || cfg.vendorName,
          modelIds,
          apiKey,
          baseUrl: asTrimmedString(input.baseUrl) || cfg.baseUrl,
          apiType: asTrimmedString(input.apiType) || cfg.apiType,
          vendor: asTrimmedString(input.vendor) || undefined,
          maxInputTokens: input.maxInputTokens,
          maxOutputTokens: input.maxOutputTokens,
          maxSteps: input.maxSteps,
          setActive: input.setActive !== false,
        });
        return {
          ok: result.ok,
          configPath: result.configPath,
          vendorName: result.vendorName,
          addedVendor: result.addedVendor,
          addedModels: result.addedModels,
          updatedModels: result.updatedModels,
          activeModel: result.active,
          activeModelResolved: result.copilot.activeResolved,
          configured: result.copilot.configured,
          vendor: result.vendor,
          models: result.vendor?.models ?? [],
          apiKeySource,
          hint: IMPORT_HINT,
        };
      },
    }));
  });

  // ---- host tool: switch active model -----------------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_set_active_model',
      description:
        "Switch Escrcpy Copilot's active model to an existing vendor/model in config.json, preserving all other Escrcpy settings, vendors, models and sessions. "
        + 'Use escrcpy_status to see the available vendors and models.',
      parameters: {
        vendorName: { type: 'string', description: 'Vendor name in Escrcpy Copilot (default from plugin config: DeepSeek).' },
        modelId: { type: 'string', required: true, description: 'Model id to activate (for example deepseek-flash).' },
        configPath: { type: 'string', description: 'Optional Escrcpy config.json path override for this call.' },
      },
      output: {
        schema: { type: 'json' },
        render: renderSetActive,
      },
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {};
        const modelId = asTrimmedString(input.modelId);
        if (!modelId) throw new Error('modelId is required');
        const vendorName = asTrimmedString(input.vendorName) || cfg.vendorName;
        const result = setActiveModel({
          configPath: resolveConfigPath(input.configPath),
          vendorName,
          modelId,
        });
        return {
          ok: result.ok,
          configPath: result.configPath,
          vendorName: result.vendorName,
          modelId: result.modelId,
          activeModel: result.active,
          activeModelResolved: result.activeResolved,
          configured: result.copilot.configured,
          vendor: result.vendor,
          models: result.vendor?.models ?? [],
        };
      },
    }));
  });

  // ---- host tool: launch the Escrcpy application -------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_launch',
      description:
        'Start the Escrcpy desktop application from the detected installation. '
        + 'Use it when Escrcpy is not running and the user wants the GUI (device mirroring, Copilot panel) rather than only the headless MCP bridge.',
      parameters: {
        escrcpyHome: {
          type: 'string',
          description: 'Optional Escrcpy installation directory override for this call (folder containing Escrcpy.exe).',
        },
      },
      output: {
        schema: { type: 'json' },
        render: renderLaunch,
      },
      async execute(args) {
        const root = discoverRoot(args?.escrcpyHome ?? '');
        if (!root) {
          return {
            ok: false,
            exe: '',
            pid: null,
            hint: 'Escrcpy installation not found. Start Escrcpy manually, or set escrcpyHome in the plugin config.',
          };
        }
        const result = launchEscrcpy({ root });
        return {
          ok: result.ok,
          exe: result.exe,
          pid: result.pid,
          root: result.root,
          hint: 'Escrcpy keeps running in the background; it is not stopped by this tool.',
        };
      },
    }));
  });

  // ---- host tool: known devices -----------------------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_devices',
      description:
        "List the Android devices Escrcpy has recorded in its config.json, with serial, model, last known connection state and screen size. "
        + 'Use it to find the serial of the device to control, or to check whether the phone is currently connected.',
      parameters: {
        configPath: {
          type: 'string',
          description: 'Optional Escrcpy config.json path override for this call.',
        },
      },
      output: {
        schema: { type: 'json' },
        render: renderDevices,
      },
      async execute(args) {
        const configPath = resolveConfigPath(args?.configPath ?? '');
        const { exists, config } = readEscrcpyConfig(configPath);
        const devices = listKnownDevices(config);
        return {
          ok: true,
          configPath,
          configExists: exists,
          devices,
          hint: 'The recorded state is Escrcpy\'s last known value; call mcp__<server>__device_list for the live connection state.',
        };
      },
    }));
  });

  // ---- host tool: Copilot sessions --------------------------------------
  ctx.inject(['tools'], (sctx) => {
    sctx.tools.register(defineTool({
      name: 'escrcpy_copilot_sessions',
      description:
        "List the Copilot conversation sessions Escrcpy stored in config.json, with the device serial, title, message count and update time. "
        + 'Use it to see the conversation history Escrcpy Copilot kept for a device.',
      parameters: {
        configPath: {
          type: 'string',
          description: 'Optional Escrcpy config.json path override for this call.',
        },
      },
      output: {
        schema: { type: 'json' },
        render: renderSessions,
      },
      async execute(args) {
        const configPath = resolveConfigPath(args?.configPath ?? '');
        const { exists, config } = readEscrcpyConfig(configPath);
        const sessions = listCopilotSessions(config);
        return {
          ok: true,
          configPath,
          configExists: exists,
          sessions,
          hint: 'Only session metadata is reported; message contents stay in Escrcpy.',
        };
      },
    }));
  });

  // ---- system prompt guidance ------------------------------------------
  ctx.inject(['systemPrompt'], (sctx) => {
    let disposeSection = null;
    sctx.effect(() => {
      disposeSection = sctx.systemPrompt.section({
        name: 'dsh-escrcpy:device-control',
        order: 600,
        text: devicePrompt,
      });
      return () => {
        if (disposeSection) disposeSection();
        disposeSection = null;
      };
    }, 'dsh-escrcpy: Escrcpy device control prompt');
  });
}
