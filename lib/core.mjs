/**
 * Shared Escrcpy helpers for the DSH Escrcpy plugin.
 *
 * This module uses only Node built-ins so it can run in two places:
 *   - inside the DeepSeek Harness host process (the plugin's tools), and
 *   - inside the stdio bridge launcher (spawned as Electron-as-Node), which
 *     exposes Escrcpy's bundled `madb` MCP server to DSH.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Relative paths inside a Windows Escrcpy installation root. */
export const MADB_REL = Object.freeze(['resources', 'extra', 'common', 'madb', 'index.mjs']);
export const ADB_REL = Object.freeze(['resources', 'extra', 'win', 'scrcpy', 'adb.exe']);
export const YADB_REL = Object.freeze(['resources', 'extra', 'common', 'yadb', 'yadb']);

/** Friendly names for DeepSeek models that Escrcpy Copilot can call. */
export const KNOWN_MODEL_NAMES = Object.freeze({
  'deepseek-flash': 'DeepSeek-V4.1-Flash',
  'deepseek-v4-flash': 'DeepSeek-V4-Flash',
  'deepseek-v4-pro': 'DeepSeek-V4-Pro',
  'deepseek-chat': 'DeepSeek-V3.2 (Chat)',
  'deepseek-reasoner': 'DeepSeek-V3.2 (Reasoner)',
});

/** Context/output limits advertised by DeepSeek's /models endpoint. */
export const KNOWN_MODEL_LIMITS = Object.freeze({
  'deepseek-flash': Object.freeze({ maxInputTokens: 1048576, maxOutputTokens: 393216 }),
  'deepseek-v4-pro': Object.freeze({ maxInputTokens: 1048576, maxOutputTokens: 393216 }),
  'deepseek-v4-flash': Object.freeze({ maxInputTokens: 1048576, maxOutputTokens: 393216 }),
});

export const DEFAULT_MAX_INPUT_TOKENS = 1048576;
export const DEFAULT_MAX_OUTPUT_TOKENS = 393216;
export const DEFAULT_MAX_STEPS = 500;

export const API_TYPES = Object.freeze(['messages', 'responses', 'chat_completions', 'completions']);

/** Default models imported into Escrcpy Copilot when no modelId is given. */
export const DEFAULT_MODEL_IDS = Object.freeze(['deepseek-flash', 'deepseek-v4-pro']);

const CONFIG_TARGET_TEMP = '.dsh-escrcpy-';
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson(value) {
  return structuredClone(value);
}

function nonEmptyString(value, name) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`${name} must be a non-empty string`);
  return text;
}

function normalizeDir(input) {
  let text = String(input ?? '').trim();
  if (!text) return '';
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  if (text === '~') text = os.homedir();
  else if (text.startsWith('~/') || text.startsWith('~\\')) text = path.join(os.homedir(), text.slice(2));
  try {
    return path.resolve(text);
  } catch {
    return '';
  }
}

/** True when `dir` contains Escrcpy's bundled madb MCP server. */
export function isEscrcpyRoot(dir) {
  if (!dir) return false;
  try {
    return fs.statSync(path.join(dir, ...MADB_REL)).isFile();
  } catch {
    return false;
  }
}

function rootFromPath(value) {
  const target = normalizeDir(value);
  if (!target) return '';
  const candidates = [target];
  try {
    if (fs.statSync(target).isFile()) candidates.unshift(path.dirname(target));
  } catch {
    // The path may not exist; try its parent below.
  }
  candidates.push(path.dirname(target));
  for (const candidate of candidates) {
    if (isEscrcpyRoot(candidate)) return candidate;
  }
  return '';
}

function runningProcessPaths(timeoutMs) {
  if (process.platform !== 'win32') return [];
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const powershellCandidates = [
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(systemRoot, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
  ];
  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    'Get-Process -Name Escrcpy,Escrcpy* |',
    'Sort-Object StartTime -Descending |',
    'Select-Object -First 5 -ExpandProperty Path',
  ].join(' ');
  for (const powershell of powershellCandidates) {
    try {
      const output = execFileSync(
        powershell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const lines = String(output ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length > 0) return lines;
    } catch {
      // Try the next PowerShell location.
    }
    if (powershell === 'powershell.exe') break;
  }
  return [];
}

function knownInstallRoots() {
  const roots = [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  for (const base of [path.join(localAppData, 'Programs'), localAppData]) {
    roots.push(path.join(base, 'escrcpy'), path.join(base, 'Escrcpy'));
  }
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  for (const base of [programFiles, programFilesX86]) {
    roots.push(path.join(base, 'Escrcpy'), path.join(base, 'escrcpy'));
  }
  roots.push(path.join(os.homedir(), 'Escrcpy'), path.join(os.homedir(), 'escrcpy'));
  return roots;
}

function tempExtractionRoots(limit = 600) {
  const bases = new Set([os.tmpdir()]);
  if (process.env.LOCALAPPDATA) bases.add(path.join(process.env.LOCALAPPDATA, 'Temp'));
  const roots = [];
  const seen = new Set();
  for (const base of bases) {
    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let entries;
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    const directories = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const full = path.join(base, entry.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          // Ignore entries that disappeared while scanning.
        }
        return { full, mtime };
      })
      .sort((left, right) => right.mtime - left.mtime)
      .slice(0, limit);
    for (const directory of directories) roots.push(directory.full);
  }
  return roots;
}

/**
 * Cached Escrcpy root, so a restart does not have to re-scan drives.
 *
 * The cache lives next to DSH's own state (`~/.dsh`), records the resolved
 * installation folder and stays valid until the folder disappears.
 */
export function rootCachePath() {
  const override = process.env.ESCRCPY_ROOT_CACHE_PATH;
  if (typeof override === 'string' && override.trim()) return path.resolve(override.trim());
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'escrcpy-root.json');
}

function readRootCache() {
  try {
    const raw = fs.readFileSync(rootCachePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const root = typeof parsed?.root === 'string' ? parsed.root : '';
    if (!root || !isEscrcpyRoot(root)) return '';
    return root;
  } catch {
    return '';
  }
}

function remember(root) {
  if (!root) return root;
  try {
    const file = rootCachePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ root, savedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
  } catch {
    // A read-only home directory must not break detection.
  }
  return root;
}

/**
 * Portable Escrcpy installs often sit directly on a drive root or in a plain
 * folder the user created (`D:\Escrcpy`). Scanning the drive roots covers the
 * common cases without walking the whole disk.
 */
export function driveRoots(limit = 12) {
  const roots = [];
  const seen = new Set();
  const add = (value) => {
    if (typeof value !== 'string' || !value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(value);
  };
  const letters = /^[A-Za-z]:\\?$/.test(process.env.SystemDrive || '') ? [process.env.SystemDrive] : [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')) letters.push(`${letter}:\\`);
  let checked = 0;
  for (const letter of letters) {
    let entries;
    try {
      entries = fs.readdirSync(letter, { withFileTypes: true });
    } catch {
      continue;
    }
    add(letter);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      if (!/escrcpy/i.test(name)) continue;
      add(path.join(letter, name));
    }
    checked += 1;
    if (checked >= limit) break;
  }
  return roots;
}

/** Install locations recorded in the Windows uninstall registry. */
export function registryInstallRoots(timeoutMs = 8000) {
  if (process.platform !== 'win32') return [];
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' |",
    'Where-Object { $_.DisplayName -like "*Escrcpy*" } |',
    'Select-Object -ExpandProperty InstallLocation',
  ].join(' ');
  try {
    const output = execFileSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return String(output ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Folders a desktop or start-menu shortcut points at. */
export function shortcutRoots(timeoutMs = 8000) {
  if (process.platform !== 'win32') return [];
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    '$shell = New-Object -ComObject WScript.Shell;',
    "$paths = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'),",
    "  [Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu'));",
    'foreach ($p in $paths) {',
    '  Get-ChildItem -Path $p -Filter *.lnk -Recurse -Depth 2 -ErrorAction SilentlyContinue |',
    '    ForEach-Object {',
    '      $t = $shell.CreateShortcut($_.FullName).TargetPath;',
    '      if ($t -like "*Escrcpy*") { $t }',
    '    }',
    '}',
  ].join(' ');
  try {
    const output = execFileSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return String(output ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Locate an Escrcpy installation.
 *
 * Search order: explicit override / `ESCRCPY_HOME`, the cached root from a
 * previous run, the path of a running Escrcpy process, standard install
 * directories, matching folders on drive roots, the uninstall registry,
 * desktop/start-menu shortcuts, then portable extraction directories (Escrcpy
 * portable unpacks into a random directory under %TEMP%).
 */
export function findEscrcpyRoot(options = {}) {
  const {
    override = '',
    includeProcess = true,
    includeCache = true,
    includeDrives = true,
    includeRegistry = true,
    includeShortcuts = true,
    timeoutMs = 8000,
  } = options;
  const checked = new Set();
  const attempt = (value) => {
    const resolved = normalizeDir(value);
    if (!resolved) return '';
    const key = resolved.toLowerCase();
    if (checked.has(key)) return '';
    checked.add(key);
    return rootFromPath(resolved);
  };

  for (const candidate of [override, process.env.ESCRCPY_HOME, process.env.ESCRCPY_ROOT, process.env.ESCRCPY_DIR]) {
    const hit = attempt(candidate);
    if (hit) return hit;
  }
  if (includeCache) {
    const hit = attempt(readRootCache());
    if (hit) return hit;
  }
  if (includeProcess) {
    for (const line of runningProcessPaths(timeoutMs)) {
      const hit = attempt(line);
      if (hit) return remember(hit);
    }
  }
  for (const candidate of knownInstallRoots()) {
    const hit = attempt(candidate);
    if (hit) return remember(hit);
  }
  if (includeDrives) {
    for (const candidate of driveRoots()) {
      const hit = attempt(candidate);
      if (hit) return remember(hit);
    }
  }
  if (includeRegistry) {
    for (const candidate of registryInstallRoots(timeoutMs)) {
      const hit = attempt(candidate);
      if (hit) return remember(hit);
    }
  }
  if (includeShortcuts) {
    for (const candidate of shortcutRoots(timeoutMs)) {
      const hit = attempt(candidate);
      if (hit) return remember(hit);
    }
  }
  for (const candidate of tempExtractionRoots()) {
    const hit = attempt(candidate);
    if (hit) return remember(hit);
  }
  return '';
}

/** Absolute paths used by Escrcpy's bundled binaries (Windows layout). */
export function escrcpyPaths(root) {
  const resolved = path.resolve(nonEmptyString(root, 'root'));
  return {
    root: resolved,
    appExe: path.join(resolved, 'Escrcpy.exe'),
    resourcesDir: path.join(resolved, 'resources'),
    madbPath: path.join(resolved, ...MADB_REL),
    adbPath: path.join(resolved, ...ADB_REL),
    yadbPath: path.join(resolved, ...YADB_REL),
  };
}

/**
 * Environment additions for running `madb/index.mjs` with Escrcpy's bundled
 * Electron runtime (the same environment Escrcpy itself uses).
 */
export function madbEnv(root, extra = {}) {
  const paths = escrcpyPaths(root);
  const nodePath = [
    path.join(paths.resourcesDir, 'app.asar', 'node_modules'),
    path.join(paths.resourcesDir, 'app.asar.unpacked', 'node_modules'),
  ].join(path.delimiter);
  return {
    ELECTRON_RUN_AS_NODE: '1',
    NODE_PATH: nodePath,
    ADB_PATH: paths.adbPath,
    YADB_PATH: paths.yadbPath,
    ...extra,
  };
}

/** Default per-user Escrcpy config file. */
export function escrcpyConfigPath() {
  const explicit = typeof process.env.ESCRCPY_CONFIG_PATH === 'string'
    ? process.env.ESCRCPY_CONFIG_PATH.trim()
    : '';
  if (explicit) return path.resolve(explicit);
  if (process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'escrcpy', 'config.json');
  }
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Roaming', 'escrcpy', 'config.json');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'escrcpy', 'config.json');
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'escrcpy', 'config.json');
}

/** Read Escrcpy's config.json; a missing file yields an empty config. */
export function readEscrcpyConfig(configPath = escrcpyConfigPath()) {
  const resolved = path.resolve(configPath);
  let text = '';
  let exists = false;
  try {
    text = fs.readFileSync(resolved, 'utf8');
    exists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(`Cannot read Escrcpy config at ${resolved}: ${error?.message ?? error}`);
    }
  }
  if (!exists || !text.trim()) return { exists, config: {} };
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`Escrcpy config at ${resolved} is not valid JSON: ${error?.message ?? error}`);
  }
  if (!isPlainObject(config)) {
    throw new Error(`Escrcpy config at ${resolved} must be a JSON object`);
  }
  return { exists, config };
}

/**
 * Write JSON atomically with Electron Store's tab indentation. A unique temp
 * file in the same directory avoids collisions between concurrent imports;
 * the existing file mode is preserved when possible.
 */
export function writeJsonAtomic(configPath, value) {
  const resolved = path.resolve(configPath);
  const directory = path.dirname(resolved);
  fs.mkdirSync(directory, { recursive: true });
  let mode;
  try {
    mode = fs.statSync(resolved).mode;
  } catch {
    mode = undefined;
  }
  const tempPath = path.join(
    directory,
    `${CONFIG_TARGET_TEMP}${path.basename(resolved)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, JSON.stringify(value, null, '\t'), {
      encoding: 'utf8',
      ...(mode === undefined ? {} : { mode }),
    });
    fs.renameSync(tempPath, resolved);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failures; report the original write error.
    }
    throw new Error(`Cannot write Escrcpy config at ${resolved}: ${error?.message ?? error}`);
  }
}

/** Parse `active: "Vendor::Model"` using the same lastIndexOf rule as Escrcpy. */
export function splitActive(active) {
  if (typeof active !== 'string' || active.length === 0) return null;
  const index = active.lastIndexOf('::');
  if (index <= 0 || index + 2 >= active.length) return null;
  return { vendorName: active.slice(0, index), modelId: active.slice(index + 2) };
}

/**
 * Key-free summary of the `copilot` section. API keys are deliberately never
 * included: callers render this directly to the model/user.
 */
export function summarizeCopilot(copilot) {
  const source = isPlainObject(copilot) ? copilot : {};
  const rawVendors = Array.isArray(source.vendors) ? source.vendors.filter(isPlainObject) : [];
  const vendors = rawVendors.map((vendor) => {
    const models = Array.isArray(vendor.models) ? vendor.models.filter(isPlainObject) : [];
    return {
      name: typeof vendor.name === 'string' ? vendor.name : '',
      isBuiltin: !!vendor.isBuiltin,
      vendor: typeof vendor.vendor === 'string' ? vendor.vendor : '',
      apiType: typeof vendor.apiType === 'string' && vendor.apiType ? vendor.apiType : 'messages',
      apiKeyConfigured: typeof vendor.apiKey === 'string' && vendor.apiKey.length > 0,
      models: models.map((model) => ({
        id: typeof model.id === 'string' ? model.id : '',
        name: typeof model.name === 'string' ? model.name : (typeof model.id === 'string' ? model.id : ''),
        url: typeof model.url === 'string' ? model.url : '',
        maxInputTokens: Number.isFinite(model.maxInputTokens) ? model.maxInputTokens : null,
        maxOutputTokens: Number.isFinite(model.maxOutputTokens) ? model.maxOutputTokens : null,
        fixed: !!model.fixed,
      })),
    };
  });
  const active = typeof source.active === 'string' && source.active ? source.active : null;
  const parsed = splitActive(active ?? '');
  const activeVendor = parsed ? vendors.find((vendor) => vendor.name === parsed.vendorName) : undefined;
  const activeModel = parsed && activeVendor ? activeVendor.models.find((model) => model.id === parsed.modelId) : undefined;
  return {
    configured: vendors.some((vendor) => vendor.apiKeyConfigured && vendor.models.length > 0),
    active,
    activeResolved: Boolean(activeVendor && activeModel),
    maxSteps: Number.isFinite(source.maxSteps) ? source.maxSteps : DEFAULT_MAX_STEPS,
    vendors,
  };
}

/** Extract the top-level `refs:` mapping from DSH's credentials YAML. */
export function parseCredentialRefs(text) {
  const refs = {};
  if (typeof text !== 'string' || !text) return refs;
  let refsIndent = null;
  let entryIndent = null;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    if (refsIndent === null) {
      if (/^refs\s*:\s*$/.test(line)) {
        refsIndent = indent;
        entryIndent = null;
      }
      continue;
    }
    if (indent <= refsIndent) {
      refsIndent = null;
      entryIndent = null;
      if (/^refs\s*:\s*$/.test(line)) refsIndent = indent;
      continue;
    }
    if (entryIndent === null) entryIndent = indent;
    // Deeper lines are nested content under a ref, not sibling refs.
    if (indent > entryIndent) continue;
    if (indent < entryIndent) entryIndent = indent;
    const match = /^(.+?)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    let key = match[1].trim();
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
      key = key.slice(1, -1);
    }
    let value = match[2].trim();
    if (!value) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    refs[key] = value;
  }
  return refs;
}

/** Look up a credential ref in DSH's local credentials file. */
export function readDshCredential(refName) {
  const name = typeof refName === 'string' ? refName.trim() : '';
  if (!name) return '';
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const candidates = [
    path.join(dshHome, '.credentials.yaml'),
    path.join(os.homedir(), '.dsh', '.credentials.yaml'),
  ];
  const seen = new Set();
  for (const file of candidates) {
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const refs = parseCredentialRefs(fs.readFileSync(file, 'utf8'));
      if (typeof refs[name] === 'string' && refs[name].trim()) return refs[name].trim();
    } catch {
      // Try the next candidate.
    }
  }
  return '';
}

function validateBaseUrl(value) {
  const url = nonEmptyString(value, 'baseUrl');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseUrl is not a valid URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseUrl must use http or https: ${url}`);
  }
  return url;
}

function positiveInteger(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.trunc(number);
}

function validateServerName(value) {
  const name = nonEmptyString(value, 'mcpServerName');
  if (!SERVER_NAME_PATTERN.test(name)) {
    throw new Error('mcpServerName must be 1-32 characters of letters, digits, "_" or "-"');
  }
  return name;
}

/** Validate/derive the MCP server namespace used for `mcp__<serverName>__*` tools. */
export function normalizeMcpServerName(value) {
  return value === undefined || value === null || String(value).trim() === ''
    ? 'escrcpy'
    : validateServerName(String(value).trim());
}

export function defaultModelName(id) {
  return KNOWN_MODEL_NAMES[id] || id;
}

function validateModelLimits(options, fallback) {
  const input = options.maxInputTokens === undefined
    ? undefined
    : positiveInteger(options.maxInputTokens, fallback.maxInputTokens);
  const output = options.maxOutputTokens === undefined
    ? undefined
    : positiveInteger(options.maxOutputTokens, fallback.maxOutputTokens);
  return { maxInputTokens: input, maxOutputTokens: output };
}

/**
 * Create or update a vendor (+ models) in Escrcpy's `copilot` config section.
 *
 * Preserves every unrelated Escrcpy setting, other vendors, other models and
 * existing sessions. Existing model names and token limits are kept unless a
 * new value is explicitly supplied. Writes atomically (unique temp file +
 * rename) with the same tab indentation Electron Store uses. The API key is
 * written to Escrcpy's config but never returned.
 */
export function importCopilotModel(options = {}) {
  const configPath = path.resolve(options.configPath || escrcpyConfigPath());
  const vendorName = nonEmptyString(options.vendorName, 'vendorName');
  const rawModelIds = Array.isArray(options.modelIds) && options.modelIds.length > 0
    ? options.modelIds
    : (options.modelId ? [options.modelId] : [...DEFAULT_MODEL_IDS]);
  const modelIds = [];
  for (const entry of rawModelIds) {
    const id = nonEmptyString(entry, 'modelId');
    if (!modelIds.includes(id)) modelIds.push(id);
  }
  if (modelIds.length === 0) throw new Error('At least one model id is required');

  const apiKey = nonEmptyString(options.apiKey, 'apiKey');
  const baseUrl = validateBaseUrl(options.baseUrl);
  const apiType = options.apiType ? nonEmptyString(options.apiType, 'apiType') : '';
  if (apiType && !API_TYPES.includes(apiType)) {
    throw new Error(`apiType must be one of: ${API_TYPES.join(', ')}`);
  }
  const vendorLabel = typeof options.vendor === 'string' && options.vendor.trim()
    ? options.vendor.trim()
    : 'Custom';

  const { config } = readEscrcpyConfig(configPath);
  const nextRoot = cloneJson(config);
  const previousCopilot = isPlainObject(nextRoot.copilot) ? nextRoot.copilot : {};
  const vendors = Array.isArray(previousCopilot.vendors)
    ? cloneJson(previousCopilot.vendors)
    : [];

  let vendor = vendors.find((entry) => isPlainObject(entry) && entry.name === vendorName);
  const addedVendor = !vendor;
  if (!vendor) {
    vendor = {
      isBuiltin: false,
      name: vendorName,
      vendor: vendorLabel,
      apiType: apiType || 'messages',
      apiKey: '',
      models: [],
    };
    vendors.push(vendor);
  }
  if (typeof vendor.vendor !== 'string' || !vendor.vendor) vendor.vendor = vendorLabel;
  if (apiType) vendor.apiType = apiType;
  else if (typeof vendor.apiType !== 'string' || !vendor.apiType) vendor.apiType = 'messages';
  vendor.apiKey = apiKey;
  if (!Array.isArray(vendor.models)) vendor.models = [];

  const addedModels = [];
  const updatedModels = [];
  for (const modelId of modelIds) {
    const limits = KNOWN_MODEL_LIMITS[modelId] || {};
    const fallback = {
      maxInputTokens: limits.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS,
      maxOutputTokens: limits.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    };
    const supplied = validateModelLimits(options, fallback);
    let model = vendor.models.find((entry) => isPlainObject(entry) && entry.id === modelId);
    if (!model) {
      model = {
        id: modelId,
        name: '',
        url: baseUrl,
        maxInputTokens: supplied.maxInputTokens ?? fallback.maxInputTokens,
        maxOutputTokens: supplied.maxOutputTokens ?? fallback.maxOutputTokens,
        fixed: false,
      };
      vendor.models.push(model);
      addedModels.push(modelId);
    } else {
      updatedModels.push(modelId);
    }
    const suppliedName = modelIds.length === 1 && typeof options.modelName === 'string'
      ? options.modelName.trim()
      : '';
    const currentName = typeof model.name === 'string' ? model.name.trim() : '';
    model.id = modelId;
    model.name = suppliedName || (currentName && currentName !== modelId ? currentName : defaultModelName(modelId));
    model.url = baseUrl;
    const nextInput = supplied.maxInputTokens
      ?? (Number.isFinite(model.maxInputTokens) && model.maxInputTokens > 0
        ? model.maxInputTokens
        : fallback.maxInputTokens);
    const nextOutput = supplied.maxOutputTokens
      ?? (Number.isFinite(model.maxOutputTokens) && model.maxOutputTokens > 0
        ? model.maxOutputTokens
        : fallback.maxOutputTokens);
    model.maxInputTokens = nextInput;
    model.maxOutputTokens = nextOutput;
    model.fixed = !!model.fixed;
  }

  const maxSteps = positiveInteger(
    options.maxSteps,
    Number.isFinite(previousCopilot.maxSteps) ? previousCopilot.maxSteps : DEFAULT_MAX_STEPS,
  );
  const fallbackActive = `${vendorName}::${modelIds[0]}`;
  const existingActive = typeof previousCopilot.active === 'string' && previousCopilot.active
    ? previousCopilot.active
    : '';
  const active = options.setActive === false && existingActive ? existingActive : fallbackActive;
  const nextCopilot = {
    ...previousCopilot,
    maxSteps,
    active,
    sessions: isPlainObject(previousCopilot.sessions) ? previousCopilot.sessions : {},
    vendors,
  };
  nextRoot.copilot = nextCopilot;
  writeJsonAtomic(configPath, nextRoot);

  const summary = summarizeCopilot(nextCopilot);
  const savedVendor = summary.vendors.find((entry) => entry.name === vendorName);
  return {
    ok: true,
    configPath,
    vendorName,
    addedVendor,
    addedModels,
    updatedModels,
    active,
    vendor: savedVendor,
    copilot: summary,
  };
}

/**
 * Switch Escrcpy Copilot's active model without touching vendors, models,
 * sessions or any other setting. Both the vendor and model must already exist.
 */
export function setActiveModel(options = {}) {
  const configPath = path.resolve(options.configPath || escrcpyConfigPath());
  const vendorName = nonEmptyString(options.vendorName, 'vendorName');
  const modelId = nonEmptyString(options.modelId, 'modelId');
  const { exists, config } = readEscrcpyConfig(configPath);
  if (!exists) throw new Error(`Escrcpy config not found at ${configPath}`);
  const copilot = isPlainObject(config.copilot) ? config.copilot : {};
  const vendors = Array.isArray(copilot.vendors) ? copilot.vendors : [];
  const vendor = vendors.find((entry) => isPlainObject(entry) && entry.name === vendorName);
  if (!vendor) throw new Error(`Vendor "${vendorName}" was not found in ${configPath}`);
  const models = Array.isArray(vendor.models) ? vendor.models : [];
  if (!models.some((entry) => isPlainObject(entry) && entry.id === modelId)) {
    throw new Error(`Model "${modelId}" was not found under vendor "${vendorName}" in ${configPath}`);
  }
  const nextRoot = cloneJson(config);
  nextRoot.copilot = { ...copilot, active: `${vendorName}::${modelId}` };
  writeJsonAtomic(configPath, nextRoot);
  const summary = summarizeCopilot(nextRoot.copilot);
  return {
    ok: true,
    configPath,
    vendorName,
    modelId,
    active: summary.active,
    activeResolved: summary.activeResolved,
    copilot: summary,
    vendor: summary.vendors.find((entry) => entry.name === vendorName),
  };
}

/**
 * Devices Escrcpy knows about, read from the `device` section of config.json.
 *
 * Escrcpy stores one entry per serial it has ever seen. The entry carries the
 * last known connection state, screen size and model name.
 */
export function listKnownDevices(config = {}) {
  const source = isPlainObject(config) ? config : {};
  const section = isPlainObject(source.device) ? source.device : {};
  const devices = [];
  for (const [serial, entry] of Object.entries(section)) {
    if (!isPlainObject(entry)) continue;
    const status = typeof entry.status === 'string' ? entry.status : (typeof entry.type === 'string' ? entry.type : '');
    devices.push({
      serial: typeof entry.serialNo === 'string' && entry.serialNo ? entry.serialNo : serial,
      name: typeof entry.name === 'string' ? entry.name : '',
      model: typeof entry.model === 'string' ? entry.model : '',
      product: typeof entry.product === 'string' ? entry.product : '',
      path: typeof entry.path === 'string' ? entry.path : '',
      status,
      online: status === 'device' || status === 'online',
      wifi: !!entry.wifi,
      screenWidth: Number.isFinite(entry.screenWidth) ? entry.screenWidth : null,
      screenHeight: Number.isFinite(entry.screenHeight) ? entry.screenHeight : null,
    });
  }
  return devices;
}

/**
 * Copilot conversation sessions stored in config.json.
 *
 * Sessions are kept per device serial. Only metadata is reported; message
 * bodies are not summarised, so a session title may be empty.
 */
export function listCopilotSessions(config = {}) {
  const source = isPlainObject(config) ? config : {};
  const copilot = isPlainObject(source.copilot) ? source.copilot : {};
  const sessions = isPlainObject(copilot.sessions) ? copilot.sessions : {};
  const list = [];
  for (const [key, entry] of Object.entries(sessions)) {
    if (!isPlainObject(entry)) {
      list.push({ key, serial: key, title: '', messageCount: 0, updatedAt: null });
      continue;
    }
    const messages = Array.isArray(entry.messages) ? entry.messages : [];
    let updatedAt = typeof entry.updatedAt === 'string' ? entry.updatedAt : null;
    if (!updatedAt && Number.isFinite(entry.timestamp)) updatedAt = new Date(entry.timestamp).toISOString();
    list.push({
      key,
      serial: typeof entry.serial === 'string' && entry.serial ? entry.serial : key,
      title: typeof entry.title === 'string' ? entry.title : '',
      messageCount: messages.length || (Number.isFinite(entry.messageCount) ? entry.messageCount : 0),
      updatedAt,
    });
  }
  return list;
}

/**
 * Start the Escrcpy desktop application.
 *
 * The application is detached from this process so Escrcpy keeps running after
 * the tool call returns; the pid is reported back for the caller.
 */
export function launchEscrcpy(options = {}) {
  const root = nonEmptyString(options.root, 'root');
  const paths = escrcpyPaths(root);
  if (!fs.existsSync(paths.appExe)) {
    throw new Error(`Escrcpy executable not found at ${paths.appExe}`);
  }
  const child = spawn(paths.appExe, [], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { ok: true, pid: child.pid ?? null, exe: paths.appExe, root: paths.root };
}
