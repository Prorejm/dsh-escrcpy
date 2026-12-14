#!/usr/bin/env node
/**
 * Stdio bridge for Escrcpy's bundled `madb` MCP server.
 *
 * Escrcpy ships a Model Context Protocol server at
 * `<Escrcpy>/resources/extra/common/madb/index.mjs`. It must be started with
 * Escrcpy's bundled Electron binary and environment (see Escrcpy's own
 * `server-manager`). This launcher locates the running Escrcpy installation and
 * proxies its stdio, so DSH's generic `@deepseek-ai/dsh-mcp-client` can start
 * it without hard-coding a moving portable-app directory.
 *
 * No JSON-RPC framing is interpreted here: stdin/stdout are inherited verbatim.
 * Diagnostics go to stderr only. `--check` prints the detected paths as JSON
 * and exits without spawning the server.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { escrcpyPaths, findEscrcpyRoot, madbEnv } from '../lib/core.mjs';

function parseArgs(argv) {
  const options = { home: '', serial: '', check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') options.check = true;
    else if (arg === '--home' || arg === '--escrcpy-home') {
      options.home = argv[index + 1] ?? '';
      index += 1;
    } else if (arg.startsWith('--home=')) options.home = arg.slice('--home='.length);
    else if (arg.startsWith('--escrcpy-home=')) options.home = arg.slice('--escrcpy-home='.length);
    else if (arg === '--serial' || arg === '--android-serial') {
      options.serial = argv[index + 1] ?? '';
      index += 1;
    } else if (arg.startsWith('--serial=')) options.serial = arg.slice('--serial='.length);
    else if (arg.startsWith('--android-serial=')) options.serial = arg.slice('--android-serial='.length);
  }
  return options;
}

function fail(message) {
  process.stderr.write(`[dsh-escrcpy] ${message}\n`);
  process.exit(1);
}

const options = parseArgs(process.argv.slice(2));

if (process.platform !== 'win32') {
  fail('The Escrcpy madb bridge currently supports Windows only (Escrcpy.exe + resources/extra/win/scrcpy/adb.exe).');
}

const override = options.home || process.env.ESCRCPY_HOME || '';
const root = findEscrcpyRoot({ override, includeProcess: true, timeoutMs: 8000 });
if (!root) {
  fail(
    "Escrcpy installation not found. Start Escrcpy, or set the plugin's escrcpyHome config " +
      '(or the ESCRCPY_HOME environment variable) to the directory containing Escrcpy.exe.',
  );
}

const paths = escrcpyPaths(root);
const madbExists = fs.existsSync(paths.madbPath);
const exeExists = fs.existsSync(paths.appExe);

if (options.check) {
  const report = {
    ok: madbExists && exeExists,
    root: paths.root,
    appExe: { path: paths.appExe, exists: exeExists },
    madb: { path: paths.madbPath, exists: madbExists },
    adb: { path: paths.adbPath, exists: fs.existsSync(paths.adbPath) },
    yadb: { path: paths.yadbPath, exists: fs.existsSync(paths.yadbPath) },
    serial: options.serial || process.env.ANDROID_SERIAL || null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(report.ok ? 0 : 1);
}

if (!madbExists) fail(`madb MCP server not found at ${paths.madbPath}`);
if (!exeExists) fail(`Escrcpy executable not found at ${paths.appExe}`);

const env = {
  ...process.env,
  ...madbEnv(root, options.serial ? { ANDROID_SERIAL: options.serial } : {}),
};

let child;
try {
  child = spawn(paths.appExe, [paths.madbPath], {
    stdio: 'inherit',
    env,
    windowsHide: true,
  });
} catch (error) {
  fail(`Could not start Escrcpy's madb server: ${error?.message ?? error}`);
}

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  try {
    child.kill();
  } catch {
    // The server may already be gone.
  }
  process.exit(code ?? 0);
}

child.on('error', (error) => fail(`Could not start Escrcpy's madb server: ${error?.message ?? error}`));
child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(typeof code === 'number' ? code : 1);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  try {
    process.on(signal, () => stop(0));
  } catch {
    // Some signals are not supported on Windows.
  }
}
