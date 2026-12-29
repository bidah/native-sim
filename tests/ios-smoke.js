import assert from 'node:assert/strict';
import { cp, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { scaffold } from '../src/commands/init.js';
import { assertFrameworkProject } from '../src/lib/project.js';
import { step, workflow } from './workflow-helpers.js';

// Real compilation belongs on GitHub's macOS runner, never a developer machine.
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUN_NATIVE_SIM_SMOKE !== '1') {
  throw new Error('Real iOS smoke tests run only in GitHub Actions on macOS with RUN_NATIVE_SIM_SMOKE=1.');
}

const cases = {
  'swiftui-release': { ui: 'swiftui', configuration: 'Release', ios: false, workspace: false },
  'swiftui-debug': { ui: 'swiftui', configuration: 'Debug', ios: true, workspace: true },
  'uikit-release': { ui: 'uikit', configuration: 'Release', ios: true, workspace: false },
  'uikit-debug': { ui: 'uikit', configuration: 'Debug', ios: false, workspace: true },
};
const name = process.env.NATIVE_SIM_SMOKE_CASE;
const scenario = cases[name];
assert.ok(scenario, 'NATIVE_SIM_SMOKE_CASE must select a documented smoke case');
assert.ok(process.env.NATIVE_SIM_SMOKE_OUTPUT, 'NATIVE_SIM_SMOKE_OUTPUT is required');
const root = process.env.NATIVE_SIM_SMOKE_OUTPUT;
const evidence = join(root, 'evidence');
const appRoot = join(root, 'Native Smoke App');
const nativeRoot = scenario.ios ? join(appRoot, 'ios') : appRoot;
const groups = new Set();
let udid, downloadServer;
await mkdir(evidence, { recursive: true });
await cp(fileURLToPath(new URL('./fixtures/native-ios', import.meta.url)), nativeRoot, { recursive: true });
if (scenario.ui === 'uikit') await copyFile(join(nativeRoot, 'UIKitApp.swift'), join(nativeRoot, 'App.swift'));
if (scenario.workspace) await cp(fileURLToPath(new URL('./fixtures/SmokeApp.xcworkspace', import.meta.url)), join(nativeRoot, 'SmokeApp.xcworkspace'), { recursive: true });
assert.equal(assertFrameworkProject(appRoot, 'native').name, 'SmokeApp');
scaffold(appRoot, { framework: 'native' });

const env = {
  ...process.env, BUILD_CONFIGURATION: scenario.configuration, SCHEME: '',
  CACHE_HIT: 'false', DEV_URL: '', GITHUB_OUTPUT: join(root, 'outputs.txt'),
};

async function execute(label, script, extra = {}) {
  console.log(`Smoke: ${label}`);
  await writeFile(join(evidence, label + '.sh'), script);
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-seuo', 'pipefail', '-s'], {
      cwd: appRoot, env: { ...env, ...extra }, detached: true, timeout: 15 * 60 * 1000,
    });
    groups.add(child.pid);
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', async code => {
      await writeFile(join(evidence, label + '.log'), stdout + stderr);
      if (code !== 0) reject(new Error(`${label} failed (${code}):\n${stdout}\n${stderr}`));
      else resolve(stdout);
    });
    child.stdin.end(script);
  });
}

async function port() {
  const server = createTcpServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}

try {
  await execute('boot', step('Boot simulator', { device: 'native-sim-smoke-fallback' }));
  udid = (await readFile(env.GITHUB_OUTPUT, 'utf8')).match(/^udid=(.+)$/m)?.[1];
  assert.ok(udid, 'Boot step must publish a simulator UDID');
  env.UDID = udid;
  await execute('build', step('Build app'));
  await execute('install', step('Install and launch app'));
  env.NATIVE_SIM_IPA_FILE = join(root, 'export/unsigned.ipa');
  await execute('prepare-shell', step('Prepare native iOS development shell'), {
    GITHUB_WORKSPACE: appRoot, PROJECT_DIR: '.', RUNNER_TEMP: root,
    GITHUB_ENV: join(root, 'shell.env'), GITHUB_PATH: join(root, 'shell.path'),
    NATIVE_SIM_PREVIEW_URL: '',
  });
  env.NATIVE_SIM_DEV_CONFIG = join(root, 'native-sim-dev.env');
  await execute('interactive-rebuild', 'bash .github/native-sim/rebuild-ios.sh');
  await delay(2000);
  const processes = await execute('running', 'xcrun simctl spawn "$UDID" launchctl list');
  assert.match(processes, /^\s*[1-9]\d*\s+.*org\.native-sim\.SmokeApp/m);
  await execute('screenshot', 'xcrun simctl io "$UDID" screenshot "$SCREENSHOT"', { SCREENSHOT: join(evidence, name + '.png') });
  const screenshot = await readFile(join(evidence, name + '.png'));
  assert.equal(screenshot.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal((await readFile(join(appRoot, 'build/native-sim-app/SmokeApp.app/Message.txt'), 'utf8')).trim(), 'Native simulator resource fixture');

  await execute('cached-install', step('Install and launch app'), { CACHE_HIT: 'true' });
  await execute('export', step('Export app archive'));
  const archive = join(appRoot, 'build/SmokeApp.app.tar.gz');
  await copyFile(archive, join(evidence, name + '.app.tar.gz'));
  await execute('uninstall', 'xcrun simctl uninstall "$UDID" org.native-sim.SmokeApp');
  downloadServer = createServer((_request, response) => createReadStream(archive).pipe(response));
  await new Promise(resolve => downloadServer.listen(0, '127.0.0.1', resolve));
  await execute('prebuilt-install', step('Install prebuilt app'), {
    APP_URL: `http://127.0.0.1:${downloadServer.address().port}/app.tar.gz`,
    APP_RELEASE_ASSET: '', APP_RELEASE_TAG: 'native-sim-build',
  });

  // One Release case exercises real capture and authenticated MJPEG streaming.
  if (name === 'swiftui-release') {
    await execute('device-ipa', step('Build unsigned device IPA'), { GITHUB_WORKSPACE: appRoot });
    const ipa = await readFile(env.NATIVE_SIM_IPA_FILE);
    assert.equal(ipa.subarray(0, 2).toString(), 'PK');
    const contents = await execute('ipa-contents', 'unzip -l "$NATIVE_SIM_IPA_FILE"');
    assert.match(contents, /Payload\/SmokeApp.app\/SmokeApp/);
    await copyFile(env.NATIVE_SIM_IPA_FILE, join(evidence, 'unsigned.ipa'));
    const previewPort = await port(), gatePort = await port();
    const captureEnv = {
      PREVIEW_PORT: String(previewPort), GATE_PORT: String(gatePort),
      SERVE_SIM_PACKAGE: workflow.match(/^      SERVE_SIM_PACKAGE: (.+)$/m)[1].replace(/^['"]|['"]$/g, ''),
      TURN_KEY_ID: '', TURN_KEY_TOKEN: '', TURN_URL: '', TURN_USERNAME: '', TURN_CREDENTIAL: '', STUN_URL: '',
      NATIVE_SIM_GATE_TOKEN: 'native-sim-smoke-fixture-token', NATIVE_SIM_AGENT_PORT: '',
    };
    await execute('preview', step('Start serve-sim'), captureEnv);
    await execute('gate', step('Start auth gate'), captureEnv);
    const base = `http://127.0.0.1:${gatePort}`;
    const denied = await fetch(base);
    assert.equal(denied.status, 403);
    const login = await fetch(base + '/?k=' + captureEnv.NATIVE_SIM_GATE_TOKEN, { redirect: 'manual' });
    assert.equal(login.status, 302);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const response = await fetch(base, { headers: { cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    await writeFile(join(evidence, 'preview.html'), html);
    const advertised = html.match(/(?:https?:\/\/[^"'<>\s]+)?\/[^"'<>\s]*\.mjpeg(?:\?[^"'<>\s]*)?/);
    const streamUrl = new URL(advertised?.[0] ?? '/stream.mjpeg', base);
    streamUrl.host = `127.0.0.1:${gatePort}`;
    streamUrl.protocol = 'http:';
    const stream = await fetch(streamUrl, { headers: { cookie }, signal: AbortSignal.timeout(30000) });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    let bytes = Buffer.alloc(0), frame;
    try {
      while (bytes.length < 8 * 1024 * 1024) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes = Buffer.concat([bytes, Buffer.from(value)]);
        const start = bytes.indexOf(Buffer.from([0xff, 0xd8]));
        const end = start < 0 ? -1 : bytes.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
        if (end > start && start >= 0) { frame = bytes.subarray(start, end + 2); break; }
      }
    } finally { await reader.cancel(); }
    assert.ok(frame, 'The real simulator stream must deliver a complete JPEG frame');
    await writeFile(join(evidence, 'stream-frame.jpg'), frame);
  }
  console.log(`Passed real iOS smoke case: ${name}`);
} finally {
  if (downloadServer) {
    downloadServer.closeAllConnections();
    await new Promise(resolve => downloadServer.close(resolve));
  }
  // Include preview diagnostics on failures while uploading no DerivedData.
  for (const log of ['serve-sim.log', 'serve-sim.json', 'gate.log']) {
    await copyFile(join(appRoot, log), join(evidence, log)).catch(() => {});
  }
  for (const group of groups) {
    try { process.kill(-group, 'SIGTERM'); } catch {}
  }
  if (udid) await execute('shutdown', 'xcrun simctl shutdown "$UDID"').catch(error => console.error(error.message));
}
