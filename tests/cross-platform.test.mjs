import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

const require = createRequire(import.meta.url);
const { parse } = require('smol-toml');
const { GitHubUpdater, REPO_URL, safeAsset } = require('../desktop/github-updater.cjs');
const platforms = ['win32', 'darwin', 'linux'];
const localVaultPrefix = Buffer.from('AXHUB-LOCAL-V1\0');

function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-cross-platform-'));
  t.after(async () => {
    const target = fs.realpathSync(root);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-cross-platform-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return path.join(root, '测试 data #');
}

// Execute the real CJS branches with a private process object: no Electron,
// real hardware commands, environment mutation or require-cache replacement.
function desktopModule(name, platform, overrides = {}) {
  const filename = fileURLToPath(new URL(`../desktop/${name}`, import.meta.url));
  const nativeRequire = createRequire(filename);
  const module = { exports: {} };
  const dependencies = id => {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    assert(!['electron', 'node:child_process', 'child_process'].includes(id),
      'Fixtures must not load Electron or execute native commands');
    return nativeRequire(id);
  };
  compileFunction(fs.readFileSync(filename, 'utf8'),
    ['require', 'module', 'exports', '__filename', '__dirname', 'Buffer', 'process'],
    { filename })(dependencies, module, module.exports, filename, path.dirname(filename), Buffer,
    { platform, arch: platform === 'darwin' ? 'arm64' : 'x64', env: {} });
  return module.exports;
}

function encryptionFor(platform, home, electron = {}, { helperAvailable = false, helperCalls = [] } = {}) {
  const bin = path.join(home, 'missing-bin');
  const { selectEncryption } = desktopModule('encryption.cjs', platform, {
    'node:fs': {
      existsSync: file => {
        assert.equal(file, path.join(bin, 'axhub-vault.exe'));
        return helperAvailable;
      },
    },
    'node:child_process': {
      spawnSync: (file, args) => {
        helperCalls.push({ file, args });
        return { status: 1, stdout: Buffer.alloc(0) };
      },
    },
  });
  return selectEncryption(electron, bin);
}

const provider = {
  id: 'fixture-provider', name: 'Fixture provider', protocol: 'responses',
  base_url: 'https://provider.invalid/v1',
};
const model = {
  id: 'fixture-route', name: 'Fixture model', model: 'fixture-upstream',
  provider_id: provider.id, kernel: 'codex',
};

function assertLocalCredential(store, expected) {
  const raw = fs.readFileSync(store.vaultFile);
  assert(raw.subarray(0, localVaultPrefix.length).equals(localVaultPrefix));
  assert.equal(fs.readFileSync(store.localKeyFile).length, 32);
  assert(!raw.includes(Buffer.from(expected)), 'The local vault must not contain a plaintext key');
  assert.equal(store.runtime('', model.id).api_key === expected, true, 'The model key must survive reload');
  assert.equal(store.state().providers[0].has_key, true);
  assert(!JSON.stringify(store.state()).includes(expected), 'GUI state must not expose credentials');
  assert(!fs.readFileSync(store.file, 'utf8').includes(expected), 'TOML must not expose credentials');
  if (process.platform !== 'win32') {
    for (const file of [store.vaultFile, store.localKeyFile])
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
}

function asset(id, name, changes = {}) {
  return {
    id, name, size: 64,
    browser_download_url: `${REPO_URL}/releases/download/v1.2.4/${encodeURIComponent(name)}`,
    ...changes,
  };
}

const releaseAssets = [
  asset(1, 'AXHub-1.2.4-Setup-x64.exe'),
  asset(2, 'AXHub-1.2.4-portable-x64.exe'),
  asset(3, 'AXHub-1.2.4-win32-x64.zip'),
  asset(4, 'AXHub-1.2.4-Setup-arm64.exe'),
  asset(5, 'AXHub-1.2.4-darwin-arm64.dmg'),
  asset(6, 'AXHub-1.2.4-mac-arm64.zip'),
  asset(7, 'AXHub-1.2.4-darwin-x64.dmg'),
  asset(8, 'AXHub-1.2.4-linux-x64.AppImage'),
  asset(9, 'AXHub-1.2.4-linux-x64.deb'),
  asset(10, 'AXHub-1.2.4-linux-x64.tar.gz'),
  asset(11, 'AXHub-1.2.4-linux-arm64.AppImage'),
  asset(12, 'AXHub-1.2.4-linux-arm64.deb'),
  asset(13, 'AXHub-1.2.4-Setup-x64.exe.blockmap'),
  asset(14, 'AXHub-1.2.4-linux-x64.AppImage.sha256'),
];

async function checkedAssets(t, platform, arch, assets) {
  const home = directory(t);
  let calls = 0;
  const updater = new GitHubUpdater({
    version: '1.2.3', directory: home, platform, arch,
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.github.com/repos/Alunixa-Code/AXHub/releases/latest');
      assert(!Object.keys(options.headers).some(name => name.toLowerCase() === 'authorization'));
      return Response.json({ tag_name: 'v1.2.4', draft: false, prerelease: false, assets });
    },
  });
  const state = await updater.check();
  assert.equal(state.status, 'available');
  assert.equal(calls, 1, 'Filtering must not download any asset');
  assert.equal(fs.existsSync(home), false, 'Checking metadata must not write download files');
  return state.assets;
}

for (const [platform, arch, accepted] of [
  ['win32', 'x64', [1, 2, 3]],
  ['darwin', 'arm64', [5, 6]],
  ['linux', 'x64', [8, 9, 10]],
]) {
  test(`${platform}/${arch} updater selects only compatible release formats and architecture`, async t => {
    const selected = await checkedAssets(t, platform, arch, releaseAssets);
    assert.deepEqual(selected.map(item => item.id), accepted);
    for (const candidate of releaseAssets)
      assert.equal(safeAsset(candidate, platform, arch), accepted.includes(candidate.id), candidate.name);
  });

  test(`${platform}/${arch} updater rejects unsafe metadata before exposing an installer`, async t => {
    const valid = releaseAssets.find(candidate => candidate.id === accepted[0]);
    const invalid = [
      { ...valid, id: 0 },
      { ...valid, id: 1.5 },
      { ...valid, size: 0 },
      { ...valid, size: 3 * 1024 ** 3 + 1 },
      { ...valid, name: `../${valid.name}` },
      { ...valid, name: `..\\${valid.name}` },
      { ...valid, browser_download_url: valid.browser_download_url.replace('https:', 'http:') },
      { ...valid, browser_download_url: valid.browser_download_url.replace('github.com', 'github.com.invalid') },
      { ...valid, browser_download_url: valid.browser_download_url.replace('/Alunixa-Code/AXHub/', '/other/repository/') },
    ];
    assert.deepEqual(await checkedAssets(t, platform, arch, invalid), []);
  });
}

test('Windows updater excludes macOS x64 ZIPs from a mixed-platform release', async t => {
  const windows = asset(21, 'AXHub-1.2.4-win32-x64.zip');
  const mac = asset(22, 'AXHub-1.2.4-mac-x64.zip');
  const selected = await checkedAssets(t, 'win32', 'x64', [windows, mac]);
  assert.deepEqual(selected.map(item => item.id), [windows.id]);
  assert.equal(safeAsset(mac, 'win32', 'x64'), false);
});

const failingStorage = [
  ['missing safeStorage', () => ({})],
  ['unavailable keyring', () => ({ safeStorage: { isEncryptionAvailable: () => false } })],
  ['safeStorage getter throws', () => Object.defineProperty({}, 'safeStorage', {
    get() { throw new Error('Fixture runtime has no safeStorage binding'); },
  })],
  ['availability throws', () => ({ safeStorage: {
    isEncryptionAvailable() { throw new Error('Fixture keyring is unavailable'); },
  } })],
  ['backend selection throws', () => ({ safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend() { throw new Error('Fixture backend is unavailable'); },
  } })],
  ['basic_text backend', calls => ({ safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text',
    encryptString() { calls.encrypt++; throw new Error('Fixture basic_text must not be used'); },
  } })],
  ['encryption throws', calls => ({ safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'fixture-keyring',
    encryptString() { calls.encrypt++; throw new Error('Fixture keyring refused encryption'); },
  } })],
];

for (const platform of ['darwin', 'linux']) {
  for (const [scenario, electron] of failingStorage) {
    test(`${platform}: ${scenario} still saves, reloads and replaces the model key`, t => {
      const home = directory(t);
      const { HubStore } = desktopModule('store.cjs', platform);
      const calls = { encrypt: 0 };
      const open = () => new HubStore(home, encryptionFor(platform, home, electron(calls)));
      let store = open();
      const original = 'fixture-only-model-key-v1', replacement = 'fixture-only-model-key-v2';
      store.saveProvider({ ...provider, api_key: original });
      store.saveModel(model);
      assertLocalCredential(store, original);
      store = open();
      assertLocalCredential(store, original);
      store.saveProvider({ ...provider, api_key: replacement });
      store = open();
      assertLocalCredential(store, replacement);
      assert(!fs.readFileSync(store.vaultFile).includes(Buffer.from(original)));
      assert.equal(fs.existsSync(store.localVaultFile), false);
      assert.equal(calls.encrypt, scenario === 'encryption throws' ? 2 : 0,
        'Only an accepted backend may attempt encryption before falling back');
    });
  }
}

for (const helperAvailable of [false, true]) {
  test(`win32: ${helperAvailable ? 'failing' : 'missing'} native vault saves and reloads the model key locally`, t => {
    const home = directory(t);
    const { HubStore } = desktopModule('store.cjs', 'win32');
    let electronCalls = 0;
    const helperCalls = [];
    const electron = { safeStorage: {
      isEncryptionAvailable() { electronCalls++; return false; },
    } };
    const open = () => new HubStore(home, encryptionFor('win32', home, electron, { helperAvailable, helperCalls }));
    const store = open();
    const key = 'fixture-only-windows-model-key';
    store.saveProvider({ ...provider, api_key: key });
    store.saveModel(model);
    assertLocalCredential(open(), key);
    assert.equal(electronCalls, 0, 'Windows must use its own vault, not Electron encryption');
    assert.deepEqual(helperCalls, helperAvailable
      ? [{ file: path.join(home, 'missing-bin', 'axhub-vault.exe'), args: ['protect'] }] : []);
  });
}

for (const platform of ['darwin', 'linux']) {
  test(`${platform}: an available non-basic_text safeStorage backend is retained`, t => {
    const home = directory(t);
    const { HubStore } = desktopModule('store.cjs', platform);
    const prefix = Buffer.from('FIXTURE-OS-VAULT\0');
    let encrypted = 0, decrypted = 0;
    const safeStorage = {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'fixture-keyring',
      encryptString: value => {
        encrypted++;
        return Buffer.concat([prefix, Buffer.from(value).reverse()]);
      },
      decryptString: value => {
        decrypted++;
        assert(value.subarray(0, prefix.length).equals(prefix));
        return Buffer.from(value.subarray(prefix.length)).reverse().toString('utf8');
      },
    };
    const encryption = encryptionFor(platform, home, { safeStorage });
    assert.equal(encryption, safeStorage);
    const store = new HubStore(home, encryption);
    const key = 'fixture-only-native-keyring-model-key';
    store.saveProvider({ ...provider, api_key: key });
    store.saveModel(model);
    const reloaded = new HubStore(home, encryption);
    assert.equal(reloaded.runtime('', model.id).api_key === key, true);
    assert.equal(encrypted, 1);
    assert.equal(decrypted, 1);
    assert.equal(fs.existsSync(store.localKeyFile), false);
    assert.equal(fs.existsSync(store.localVaultFile), false);
    assert(!fs.readFileSync(store.vaultFile).includes(Buffer.from(key)));
  });
}

for (const platform of platforms) {
  test(`${platform}: setup placeholder survives restart, model replacement and removal without becoming a route`, t => {
    const home = directory(t);
    const { HubStore } = desktopModule('store.cjs', platform);
    const open = () => new HubStore(home, encryptionFor(platform, home));
    let store = open();
    const catalog = () => JSON.parse(fs.readFileSync(store.catalogFile, 'utf8')).models;
    const assertSetup = () => {
      const entries = catalog();
      assert.equal(entries.length, 1);
      const [setup] = entries;
      assert.equal(setup.slug, 'axhub-setup');
      assert.equal(setup.is_default, true);
      assert.equal(setup.visibility, 'list');
      assert.equal(setup.supported_in_api, true);
      assert(Number.isSafeInteger(setup.context_window) && setup.context_window > 0);
      assert.equal(setup.max_context_window, setup.context_window);
      assert.deepEqual(store.state().models, []);
      assert.equal(store.state().default_model, '');
      const document = parse(fs.readFileSync(store.file, 'utf8'));
      assert.equal(document.model, 'axhub-setup');
      assert.equal(document.model_catalog_json, store.catalogFile);
      assert.throws(() => store.runtime('', 'axhub-setup'), /Add a provider and model/);
      assert.throws(() => store.select({ model_id: 'axhub-setup' }), /configured model/);
    };
    assertSetup();
    store = open();
    assertSetup();
    const key = 'fixture-only-placeholder-lifecycle-key';
    store.saveProvider({ ...provider, api_key: key });
    assertSetup();
    store.saveModel(model);
    store.saveModel({ ...model, id: 'second-route', model: 'second-upstream', default: true });
    store = open();
    assert.deepEqual(catalog().map(entry => entry.slug), [model.id, 'second-route']);
    assert.deepEqual(catalog().filter(entry => entry.is_default).map(entry => entry.slug), ['second-route']);
    store.removeModel(model.id);
    assert.deepEqual(catalog().map(entry => entry.slug), ['second-route']);
    assert.equal(parse(fs.readFileSync(store.file, 'utf8')).model, 'second-route');
    store.removeModel('second-route');
    assertSetup();
    store = open();
    assertSetup();
    assert.equal(store.state().providers[0].has_key, true, 'Removing models must not remove the provider key');
    store.saveModel(model);
    assert.deepEqual(catalog().map(entry => entry.slug), [model.id]);
    assert.equal(catalog()[0].is_default, true);
    assertLocalCredential(open(), key);
  });

  test(`${platform}: installation identity uses only mocked native sources and ping sends only its hash`, async t => {
    const home = directory(t);
    const identity = platform === 'linux' ? '0123456789abcdef0123456789abcdef' : '01234567-89ab-cdef-0123-456789abcdef';
    const commands = [], files = [];
    const usage = desktopModule('usage.cjs', platform, {
      'node:child_process': {
        execFile: (file, args, options, callback) => {
          commands.push({ file, args });
          assert.equal(options.windowsHide, true);
          assert.equal(options.timeout, 1800);
          const stdout = platform === 'win32' ? `MachineGuid    REG_SZ    ${identity}\r\n`
            : `"IOPlatformUUID" = "${identity.toUpperCase()}"`;
          callback(null, stdout);
        },
      },
      'node:fs/promises': {
        readFile: async (file, encoding) => {
          assert.equal(platform, 'linux', 'Hardware identity must not read application files');
          assert.equal(encoding, 'utf8');
          files.push(file);
          if (file === '/etc/machine-id') return 'invalid-fixture-id\n';
          assert.equal(file, '/var/lib/dbus/machine-id');
          return `${identity}\n`;
        },
      },
    });
    const requests = [];
    await usage.ping({
      directory: home, version: '1.2.3', readIdentity: () => usage.machineIdentity(),
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        return new Response('{}');
      },
    });
    // ping deliberately swallows errors, so assert on captured data outside fetchImpl.
    assert.equal(requests.length, 1, 'A failed platform identity mock must not be silently swallowed by ping');
    const [{ url, options }] = requests;
    assert.equal(url, `${usage.STATS_URL}/api/ping`);
    const data = JSON.parse(options.body);
    assert.deepEqual(Object.keys(data).sort(), ['hwid', 'platform', 'version']);
    assert.equal(data.hwid, usage.hashIdentity(identity));
    assert.equal(data.platform, platform);
    assert.equal(data.version, '1.2.3');
    assert(!options.body.toLowerCase().includes(identity), 'Raw hardware identity must never be sent');
    if (platform === 'linux') {
      assert.deepEqual(commands, []);
      assert.deepEqual(files, ['/etc/machine-id', '/var/lib/dbus/machine-id']);
    } else {
      assert.deepEqual(files, []);
      assert.deepEqual(commands, platform === 'win32'
        ? [{ file: 'reg.exe', args: ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'] }]
        : [{ file: '/usr/sbin/ioreg', args: ['-rd1', '-c', 'IOPlatformExpertDevice'] }]);
    }
    assert.equal(fs.existsSync(home), false, 'A hardware-backed ping must not create a fallback identity file');
  });
}

test('failed machine identity and corrupt legacy fallback still send a stable Unix installation hash', async t => {
  const dir = directory(t);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'axhub-installation-id'), '');
  const {ping} = require('../desktop/usage.cjs');
  const bodies = [], diagnostics = [];
  for (const platform of ['darwin', 'linux']) {
    await ping({directory:dir,version:'1.2.3',platform,readIdentity:()=>{throw new Error('fixture');},
      fetchImpl:async (_url, options)=>{
        bodies.push(JSON.parse(options.body));
        return {ok:false,status:503};
      },
      log:message=>diagnostics.push(message),
    });
  }
  assert.deepEqual(bodies.map(body=>body.platform), ['darwin','linux']);
  assert.match(bodies[0].hwid,/^[a-f0-9]{64}$/);
  assert.equal(bodies[0].hwid,bodies[1].hwid);
  assert.deepEqual(diagnostics,['usage ping HTTP 503','usage ping HTTP 503']);
  assert.equal(fs.readFileSync(path.join(dir,'axhub-installation-id'),'utf8'),'');
});

test('bootstrap statically separates Electron userData, sessionData and IPC identity from the shared home', () => {
  const source = fs.readFileSync(new URL('../desktop/bootstrap.cjs', import.meta.url), 'utf8');
  assert.match(source, /const\s+runtimeHome\s*=\s*process\.env\.AXHUB_USER_DATA\s*\|\|\s*path\.join\(app\.getPath\(['"]appData['"]\),\s*['"]AXHub['"]\)/);
  assert.match(source, /process\.env\.CODEX_ELECTRON_USER_DATA_PATH\s*=\s*runtimeHome/);
  assert.match(source, /app\.setPath\(['"]userData['"],\s*runtimeHome\)/);
  assert.match(source, /app\.setPath\(['"]sessionData['"],\s*path\.join\(runtimeHome,\s*['"]Chromium['"]\)\)/);
  assert.match(source, /process\.env\.AXHUB_IPC_NAMESPACE\s*=\s*instanceNamespace\(runtimeHome\)/);
  assert.match(source, /schedulePing\(\{\s*directory:\s*runtimeHome,/);
  const userData = source.search(/app\.setPath\(['"]userData['"]/);
  assert(userData < source.indexOf('app.requestSingleInstanceLock('),
    'The AXHub userData path must be selected before acquiring the instance lock');
});
