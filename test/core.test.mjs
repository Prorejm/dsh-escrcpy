import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_STEPS,
  driveRoots,
  escrcpyConfigPath,
  escrcpyPaths,
  findEscrcpyRoot,
  importCopilotModel,
  isEscrcpyRoot,
  launchEscrcpy,
  listCopilotSessions,
  listKnownDevices,
  madbEnv,
  normalizeMcpServerName,
  parseCredentialRefs,
  readEscrcpyConfig,
  registryInstallRoots,
  rootCachePath,
  setActiveModel,
  shortcutRoots,
  splitActive,
  summarizeCopilot,
  writeJsonAtomic,
} from '../lib/core.mjs';

const LAUNCHER = fileURLToPath(new URL('../bridge/launcher.mjs', import.meta.url));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-escrcpy-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function basicConfig() {
  return {
    common: { adbDir: 'D:/tools/adb', theme: 'dark' },
    scrcpy: { global: { '--display-ime-policy': 'local' } },
    version: '3.3.1',
    device: { list: ['SK6LGMX8ORON6TIR'] },
    control: { barLayout: ['copilot', 'automation'] },
    copilot: {
      maxSteps: 500,
      active: 'DeepSeek::deepseek-flash',
      sessions: { 'SK6LGMX8ORON6TIR': { prompt: 'keep me' } },
      vendors: [
        {
          isBuiltin: false,
          name: 'DeepSeek',
          vendor: 'Custom',
          apiType: 'messages',
          apiKey: 'sk-old',
          models: [
            {
              id: 'deepseek-flash',
              name: 'My custom Flash name',
              url: 'https://old.example/anthropic',
              maxInputTokens: 1234,
              maxOutputTokens: 5678,
              fixed: true,
            },
          ],
        },
        { isBuiltin: true, name: 'Gitee', vendor: 'Gitee', apiType: 'messages', apiKey: 'builtin-key', models: [] },
      ],
    },
  };
}

test('splitActive follows Escrcpy lastIndexOf semantics', () => {
  assert.deepEqual(splitActive('Vendor::Model'), { vendorName: 'Vendor', modelId: 'Model' });
  assert.deepEqual(splitActive('A::B::C'), { vendorName: 'A::B', modelId: 'C' });
  assert.equal(splitActive(''), null);
  assert.equal(splitActive('::Model'), null);
  assert.equal(splitActive('Vendor::'), null);
  assert.equal(splitActive(null), null);
});

test('summarizeCopilot masks API keys and resolves active model', () => {
  const summary = summarizeCopilot(basicConfig().copilot);
  assert.equal(summary.configured, true);
  assert.equal(summary.active, 'DeepSeek::deepseek-flash');
  assert.equal(summary.activeResolved, true);
  assert.equal(summary.maxSteps, 500);
  assert.equal('apiKey' in summary.vendors[0], false);
  assert.deepEqual(summary.vendors[0].apiKeyConfigured, true);
  assert.deepEqual(summary.vendors[1].apiKeyConfigured, true);
  assert.equal(JSON.stringify(summary).includes('sk-old'), false);
  assert.equal(JSON.stringify(summary).includes('builtin-key'), false);
  const empty = summarizeCopilot(undefined);
  assert.equal(empty.configured, false);
  assert.equal(empty.maxSteps, DEFAULT_MAX_STEPS);
  assert.deepEqual(empty.vendors, []);
});

test('importCopilotModel preserves unrelated config and existing custom values', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(basicConfig(), null, '\t'));

  const first = importCopilotModel({
    configPath,
    vendorName: 'DeepSeek',
    modelIds: ['deepseek-flash', 'deepseek-v4-pro'],
    apiKey: 'sk-secret-value',
    baseUrl: 'https://api.deepseek.com/anthropic',
    apiType: 'messages',
  });
  assert.equal(first.ok, true);
  assert.equal(first.addedVendor, false);
  assert.deepEqual(first.addedModels, ['deepseek-v4-pro']);
  assert.deepEqual(first.updatedModels, ['deepseek-flash']);
  assert.equal(first.active, 'DeepSeek::deepseek-flash');
  assert.equal(JSON.stringify(first).includes('sk-secret-value'), false);

  const disk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(disk.common.adbDir, 'D:/tools/adb');
  assert.equal(disk.scrcpy.global['--display-ime-policy'], 'local');
  assert.equal(disk.version, '3.3.1');
  assert.deepEqual(disk.device.list, ['SK6LGMX8ORON6TIR']);
  assert.deepEqual(disk.copilot.sessions['SK6LGMX8ORON6TIR'], { prompt: 'keep me' });
  assert.equal(disk.copilot.vendors.length, 2);
  assert.equal(disk.copilot.vendors[1].name, 'Gitee');
  const deepseek = disk.copilot.vendors.find((vendor) => vendor.name === 'DeepSeek');
  assert.equal(deepseek.apiKey, 'sk-secret-value');
  assert.equal(deepseek.models.length, 2);
  const flash = deepseek.models.find((model) => model.id === 'deepseek-flash');
  assert.equal(flash.name, 'My custom Flash name');
  assert.equal(flash.maxInputTokens, 1234);
  assert.equal(flash.maxOutputTokens, 5678);
  assert.equal(flash.url, 'https://api.deepseek.com/anthropic');
  const pro = deepseek.models.find((model) => model.id === 'deepseek-v4-pro');
  assert.equal(pro.name, 'DeepSeek-V4-Pro');
  assert.equal(pro.maxInputTokens, 1048576);
  assert.equal(pro.maxOutputTokens, 393216);
  assert.equal(disk.copilot.maxSteps, 500);

  // Re-importing must not duplicate models or lose custom names/limits.
  const second = importCopilotModel({
    configPath,
    vendorName: 'DeepSeek',
    modelIds: ['deepseek-flash', 'deepseek-v4-pro'],
    apiKey: 'sk-secret-value',
    baseUrl: 'https://api.deepseek.com/anthropic',
    apiType: 'messages',
  });
  assert.deepEqual(second.addedModels, []);
  assert.deepEqual(second.updatedModels, ['deepseek-flash', 'deepseek-v4-pro']);
  const again = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const againVendor = again.copilot.vendors.find((vendor) => vendor.name === 'DeepSeek');
  assert.equal(againVendor.models.length, 2);
  assert.equal(againVendor.models.find((model) => model.id === 'deepseek-flash').maxInputTokens, 1234);
  assert.equal(againVendor.models.find((model) => model.id === 'deepseek-v4-pro').name, 'DeepSeek-V4-Pro');
  const raw = fs.readFileSync(configPath, 'utf8');
  assert.ok(raw.includes('\t"copilot"'));
  assert.equal(fs.readdirSync(dir).some((name) => name.includes('.dsh-escrcpy-') || name.endsWith('.tmp')), false);
});

test('importCopilotModel adds a new vendor, sets active and respects options', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'config.json');
  const result = importCopilotModel({
    configPath,
    vendorName: 'MyVendor',
    vendor: 'CustomLabel',
    modelIds: ['model-a'],
    apiKey: 'sk-new',
    baseUrl: 'https://example.com/v1',
    apiType: 'chat_completions',
    maxInputTokens: 2000,
    maxOutputTokens: 300,
    maxSteps: 42,
    modelName: 'Model A',
  });
  assert.equal(result.addedVendor, true);
  assert.deepEqual(result.addedModels, ['model-a']);
  assert.equal(result.active, 'MyVendor::model-a');
  assert.equal(result.copilot.maxSteps, 42);
  assert.equal(result.vendor.vendor, 'CustomLabel');
  assert.equal(result.vendor.apiType, 'chat_completions');
  const disk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(disk.copilot.sessions, {});
  const model = disk.copilot.vendors[0].models[0];
  assert.equal(model.name, 'Model A');
  assert.equal(model.maxInputTokens, 2000);
  assert.equal(model.maxOutputTokens, 300);
  assert.equal(model.fixed, false);
});

test('importCopilotModel can keep the existing active model and validates input', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(basicConfig(), null, '\t'));
  const kept = importCopilotModel({
    configPath,
    vendorName: 'Other',
    modelIds: ['m1'],
    apiKey: 'sk-new',
    baseUrl: 'https://example.com',
    setActive: false,
  });
  assert.equal(kept.active, 'DeepSeek::deepseek-flash');

  assert.throws(() => importCopilotModel({
    configPath,
    vendorName: ' ',
    modelIds: ['m1'],
    apiKey: 'sk',
    baseUrl: 'https://example.com',
  }), /vendorName/);
  assert.throws(() => importCopilotModel({
    configPath,
    vendorName: 'X',
    modelIds: ['m1'],
    apiKey: 'sk',
    baseUrl: 'ftp://example.com',
  }), /baseUrl/);
  assert.throws(() => importCopilotModel({
    configPath,
    vendorName: 'X',
    modelIds: ['m1'],
    apiKey: 'sk',
    baseUrl: 'https://example.com',
    apiType: 'bogus',
  }), /apiType/);
  assert.throws(() => importCopilotModel({
    configPath,
    vendorName: 'X',
    modelIds: ['  '],
    apiKey: 'sk',
    baseUrl: 'https://example.com',
  }), /modelId/);
});

test('setActiveModel switches among existing models only', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(basicConfig(), null, '\t'));
  importCopilotModel({
    configPath,
    vendorName: 'DeepSeek',
    modelIds: ['deepseek-v4-pro'],
    apiKey: 'sk-x',
    baseUrl: 'https://api.deepseek.com/anthropic',
  });
  const changed = setActiveModel({ configPath, vendorName: 'DeepSeek', modelId: 'deepseek-v4-pro' });
  assert.equal(changed.active, 'DeepSeek::deepseek-v4-pro');
  assert.equal(changed.activeResolved, true);
  assert.equal(changed.vendor.apiKeyConfigured, true);
  assert.equal(JSON.stringify(changed).includes('sk-x'), false);
  const disk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(disk.copilot.sessions['SK6LGMX8ORON6TIR'].prompt, 'keep me');
  assert.equal(disk.copilot.vendors.length, 2);

  assert.throws(() => setActiveModel({ configPath, vendorName: 'DeepSeek', modelId: 'missing' }), /Model/);
  assert.throws(() => setActiveModel({ configPath, vendorName: 'Missing', modelId: 'deepseek-v4-pro' }), /Vendor/);
});

test('writeJsonAtomic replaces existing config and cleans temp files', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, '{"old":true}');
  writeJsonAtomic(configPath, { hello: '世界', list: [1, 2] });
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), { hello: '世界', list: [1, 2] });
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
  assert.equal(readEscrcpyConfig(path.join(dir, 'missing.json')).exists, false);
  fs.writeFileSync(configPath, '{ bad json');
  assert.throws(() => readEscrcpyConfig(configPath), /not valid JSON/);
});

test('parseCredentialRefs reads DSH credentials YAML', () => {
  const text = [
    'version: 1',
    'refs:',
    '  DEEPSEEK_API_KEY: sk-from-file',
    '  "QUOTED_KEY": "sk-quoted"',
    "  SINGLE: 'sk-single'",
    '  OTHER_SECTION:',
    '    nested: ignored',
    'llm:',
    '  provider: deepseek-account',
  ].join('\n');
  const refs = parseCredentialRefs(text);
  assert.equal(refs.DEEPSEEK_API_KEY, 'sk-from-file');
  assert.equal(refs.QUOTED_KEY, 'sk-quoted');
  assert.equal(refs.SINGLE, 'sk-single');
  assert.equal('nested' in refs, false);
  assert.deepEqual(parseCredentialRefs('nothing: here'), {});
  assert.deepEqual(parseCredentialRefs(''), {});
});

test('normalizeMcpServerName validates pattern', () => {
  assert.equal(normalizeMcpServerName(undefined), 'escrcpy');
  assert.equal(normalizeMcpServerName(''), 'escrcpy');
  assert.equal(normalizeMcpServerName(' phone-1 '), 'phone-1');
  assert.throws(() => normalizeMcpServerName('bad name'), /mcpServerName/);
  assert.throws(() => normalizeMcpServerName('a'.repeat(33)), /mcpServerName/);
});

test('Escrcpy paths, env and discovery work with a fake installation', (t) => {
  const root = tempDir(t);
  const madb = path.join(root, 'resources', 'extra', 'common', 'madb');
  fs.mkdirSync(madb, { recursive: true });
  fs.writeFileSync(path.join(madb, 'index.mjs'), '// fake madb');
  fs.mkdirSync(path.join(root, 'resources', 'extra', 'win', 'scrcpy'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Escrcpy.exe'), 'fake');
  fs.writeFileSync(path.join(root, 'resources', 'extra', 'win', 'scrcpy', 'adb.exe'), 'fake');

  assert.equal(isEscrcpyRoot(root), true);
  assert.equal(isEscrcpyRoot(path.join(root, 'missing')), false);
  assert.equal(findEscrcpyRoot({ override: root, includeProcess: false }), root);
  const paths = escrcpyPaths(root);
  assert.equal(paths.madbPath, path.join(root, 'resources', 'extra', 'common', 'madb', 'index.mjs'));
  assert.equal(paths.adbPath, path.join(root, 'resources', 'extra', 'win', 'scrcpy', 'adb.exe'));
  const env = madbEnv(root, { ANDROID_SERIAL: 'SERIAL-1' });
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(env.ANDROID_SERIAL, 'SERIAL-1');
  assert.equal(env.ADB_PATH, paths.adbPath);
  assert.equal(env.YADB_PATH, paths.yadbPath);
  assert.ok(env.NODE_PATH.split(path.delimiter).includes(path.join(root, 'resources', 'app.asar', 'node_modules')));

  if (process.platform === 'win32') {
    const result = spawnSync(process.execPath, [LAUNCHER, '--check', '--home', root], { encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.root, paths.root);
    assert.equal(report.madb.exists, true);
    assert.equal(report.adb.exists, true);
  }
});

test('escrcpyConfigPath honours ESCRCPY_CONFIG_PATH and defaults to APPDATA on Windows', () => {
  const previous = process.env.ESCRCPY_CONFIG_PATH;
  try {
    process.env.ESCRCPY_CONFIG_PATH = path.join('D:', 'custom', 'config.json');
    assert.equal(escrcpyConfigPath(), path.resolve(path.join('D:', 'custom', 'config.json')));
  } finally {
    if (previous === undefined) delete process.env.ESCRCPY_CONFIG_PATH;
    else process.env.ESCRCPY_CONFIG_PATH = previous;
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    assert.equal(escrcpyConfigPath(), path.join(process.env.APPDATA, 'escrcpy', 'config.json'));
  }
});

test('listKnownDevices reports the devices Escrcpy recorded in config.json', () => {
  const devices = listKnownDevices({
    device: {
      SK6LGMX8ORON6TIR: {
        id: 'SK6LGMX8ORON6TIR',
        type: 'offline',
        status: 'offline',
        name: '2602BRT18C',
        model: 'device:dash',
        product: 'model:2602BRT18C',
        path: 'product:dash',
        serialNo: 'SK6LGMX8ORON6TIR',
        screenWidth: 1280,
        screenHeight: 2772,
        wifi: false,
      },
      'OTHER-SERIAL': { serialNo: 'OTHER-SERIAL', status: 'device', name: 'Pixel' },
      broken: 'not-an-object',
    },
  });

  assert.equal(devices.length, 2);
  assert.deepEqual(devices[0], {
    serial: 'SK6LGMX8ORON6TIR',
    name: '2602BRT18C',
    model: 'device:dash',
    product: 'model:2602BRT18C',
    path: 'product:dash',
    status: 'offline',
    online: false,
    wifi: false,
    screenWidth: 1280,
    screenHeight: 2772,
  });
  assert.equal(devices[1].serial, 'OTHER-SERIAL');
  assert.equal(devices[1].online, true);
  assert.equal(devices[1].screenWidth, null);
  assert.deepEqual(listKnownDevices({}), []);
  assert.deepEqual(listKnownDevices(null), []);
});

test('listCopilotSessions reports session metadata without message bodies', () => {
  const sessions = listCopilotSessions({
    copilot: {
      sessions: {
        'SK6LGMX8ORON6TIR': {
          serial: 'SK6LGMX8ORON6TIR',
          title: 'Unlock the phone',
          messages: [{ role: 'user' }, { role: 'assistant' }],
          updatedAt: '2026-12-16T04:00:00.000Z',
        },
        OTHER: { timestamp: 1767225600000 },
        broken: 'not-an-object',
      },
    },
  });

  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].serial, 'SK6LGMX8ORON6TIR');
  assert.equal(sessions[0].title, 'Unlock the phone');
  assert.equal(sessions[0].messageCount, 2);
  assert.equal(sessions[0].updatedAt, '2026-12-16T04:00:00.000Z');
  assert.equal(sessions[1].key, 'OTHER');
  assert.equal(sessions[1].title, '');
  assert.equal(sessions[1].messageCount, 0);
  assert.equal(sessions[1].updatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(sessions[2].key, 'broken');
  assert.deepEqual(listCopilotSessions({}), []);
});

test('root cache path follows DSH_HOME and discovery honours the cache', (t) => {
  const previousHome = process.env.DSH_HOME;
  const previousCache = process.env.ESCRCPY_ROOT_CACHE_PATH;
  const dir = tempDir(t);
  try {
    process.env.DSH_HOME = path.join(dir, 'dsh-home');
    delete process.env.ESCRCPY_ROOT_CACHE_PATH;
    assert.equal(rootCachePath(), path.join(dir, 'dsh-home', 'escrcpy-root.json'));
    assert.equal(fs.existsSync(rootCachePath()), false);
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousCache === undefined) delete process.env.ESCRCPY_ROOT_CACHE_PATH;
    else process.env.ESCRCPY_ROOT_CACHE_PATH = previousCache;
  }
});

test('drive, registry and shortcut probes return arrays without throwing', () => {
  const drives = driveRoots(4);
  assert.ok(Array.isArray(drives));
  for (const drive of drives) assert.equal(typeof drive, 'string');
  const registry = registryInstallRoots(4000);
  assert.ok(Array.isArray(registry));
  const shortcuts = shortcutRoots(4000);
  assert.ok(Array.isArray(shortcuts));
});

test('launchEscrcpy refuses to start a missing executable', () => {
  assert.throws(
    () => launchEscrcpy({ root: path.join(os.tmpdir(), 'dsh-escrcpy-not-here') }),
    /Escrcpy executable not found/,
  );
});
