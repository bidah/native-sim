import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { cliFixture } from './cli-helpers.js';
import { fixture, file } from './helpers.js';
import { block, enabled, run } from './workflow-helpers.js';

const rebuild = readFileSync(new URL('../templates/rebuild-ios.sh', import.meta.url), 'utf8').replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy');
const exportIpa = readFileSync(new URL('../templates/export-ipa.sh', import.meta.url), 'utf8').replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy');

test('SSH and device export dispatch together and print the SSH connection location', (t) => {
  const f = cliFixture(t);
  f.file('Hello.xcodeproj/project.pbxproj', '{}');
  const result = f.run('up', '--framework=native', '--ssh', '--export-ipa', '--minutes', '35', '--no-open');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(f.dispatch().ssh, 'true');
  assert.equal(f.dispatch().export_ipa, 'true');
  assert.equal(f.dispatch().minutes, '35');
  assert.match(result.stdout, /Start Upterm SSH session/);
  assert.match(result.stdout, /native-sim-rebuild or native-sim-export-ipa/);
  assert.equal(f.read('unsigned.ipa'), 'fixture IPA');
  for (const helper of ['rebuild-ios.sh', 'export-ipa.sh']) assert.ok(existsSync(join(f.app, '.github/native-sim', helper)));
});

test('IPA-only aliases download the IPA without polling a stream or starting simulator steps', (t) => {
  for (const option of ['--mode=ipa', '--no-simulator']) {
    const f = cliFixture(t);
    f.file('Hello.xcodeproj/project.pbxproj', '{}');
    const result = f.run('up', '--framework=native', option, '--no-open');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.dispatch().mode, 'ipa');
    assert.equal(f.dispatch().export_ipa, 'true');
    assert.equal(f.read('unsigned.ipa'), 'fixture IPA');
    assert.equal(f.calls().some(call => call[1] === 'api' && call[2].endsWith('/statuses')), false);
    for (const name of ['Boot simulator', 'Start serve-sim', 'Start auth gate', 'Open tunnel and publish URL', 'Build app']) {
      assert.equal(enabled(name, { mode: 'ipa' }), false, name);
    }
  }
  assert.ok(block('Start Upterm SSH session').includes('          limit-access-to-actor: true'));
  assert.equal(enabled('Start Upterm SSH session', { ssh: 'false' }), false);
  assert.equal(enabled('Start Upterm SSH session', { ssh: 'true' }), true);
});

test('invalid device export combinations fail before git or GitHub actions', (t) => {
  const f = cliFixture(t, { existingRepo: false });
  for (const args of [
    ['--framework=react-native', '--export-ipa'],
    ['--framework=native', '--mode=app', '--export-ipa'],
    ['--framework=native', '--mode=ipa', '--agent'],
    ['--framework=native', '--mode=ipa', '--export'],
    ['--framework=native', '--mode=ipa', '--dev'],
    ['--framework=native', '--mode=go', '--no-simulator'],
  ]) {
    const result = f.run('up', ...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /IPA export requires|cannot be combined|--dev requires/);
  }
  assert.equal(existsSync(join(f.app, '.git')), false);
  assert.equal(existsSync(join(f.root, 'calls.jsonl')), false);
});

test('SSH rebuild uses the saved scheme/configuration and reinstalls/relaunches the simulator app', (t) => {
  const directory = fixture(t);
  file(directory, 'ios/Hello App.xcodeproj/project.pbxproj', '{}');
  file(directory, 'config.env', 'export NATIVE_SIM_PROJECT_DIR="$PWD"\nexport NATIVE_SIM_SCHEME="Custom Scheme"\nexport NATIVE_SIM_CONFIGURATION=Debug\nexport NATIVE_SIM_UDID=fixture-device\n');
  const tools = `
    export NATIVE_SIM_DEV_CONFIG="$PWD/config.env"
    xcodebuild() {
      printf '%s\\n' "$@" > args.txt
      mkdir -p build/ios/Build/Products/Debug-iphonesimulator/Hello.app
    }
    plistbuddy() { echo com.example.hello; }
    xcrun() { printf '%s\\n' "$*" >> commands.txt; }
  `;
  const result = run(directory, rebuild, tools);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(directory, 'args.txt'), 'utf8'), /-scheme\nCustom Scheme\n-configuration\nDebug\n-sdk\niphonesimulator/);
  assert.match(readFileSync(join(directory, 'commands.txt'), 'utf8'), /simctl install fixture-device[\s\S]*simctl launch fixture-device com.example.hello/);
  const failure = run(directory, rebuild, tools + '\nxcodebuild() { return 42; }\n');
  assert.equal(failure.status, 42);
  const missingConfig = run(directory, rebuild, "export NATIVE_SIM_DEV_CONFIG=''\n");
  assert.equal(missingConfig.status, 1);
  assert.match(missingConfig.stderr, /inside a native-sim/);
});

test('device export builds unsigned arm64 Release and packages a Payload without signing material', (t) => {
  const directory = fixture(t);
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  const tools = `
    export NATIVE_SIM_PROJECT_DIR="$PWD" NATIVE_SIM_IPA_FILE="$PWD/export/unsigned.ipa"
    export NATIVE_SIM_DEV_CONFIG='' NATIVE_SIM_SCHEME=''
    xcodebuild() {
      printf '%s\\n' "$@" > args.txt
      mkdir -p build/native-sim-device/Build/Products/Release-iphoneos/Hello.app/_CodeSignature
      printf binary > build/native-sim-device/Build/Products/Release-iphoneos/Hello.app/Hello
      printf profile > build/native-sim-device/Build/Products/Release-iphoneos/Hello.app/embedded.mobileprovision
    }
    plistbuddy() { echo iPhoneOS; }
    ditto() {
      test -f "$4/Hello.app/Hello" || return 91
      test ! -d "$4/Hello.app/_CodeSignature" || return 92
      test ! -f "$4/Hello.app/embedded.mobileprovision" || return 93
      printf fixture-ipa > "$5"
    }
  `;
  const result = run(directory, exportIpa, tools);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const args = readFileSync(join(directory, 'args.txt'), 'utf8');
  assert.match(args, /-configuration\nRelease\n-sdk\niphoneos\n-destination\ngeneric\/platform=iOS/);
  assert.match(args, /ARCHS=arm64\nCODE_SIGNING_ALLOWED=NO\nCODE_SIGNING_REQUIRED=NO/);
  assert.equal(readFileSync(join(directory, 'export/unsigned.ipa'), 'utf8'), 'fixture-ipa');
  const failed = run(directory, exportIpa, tools + '\nxcodebuild() { return 42; }\n');
  assert.equal(failed.status, 42);
  assert.equal(readFileSync(join(directory, 'export/unsigned.ipa'), 'utf8'), 'fixture-ipa');
  const simulator = run(directory, exportIpa, tools + '\nplistbuddy() { echo iPhoneSimulator; }\n');
  assert.equal(simulator.status, 1);
  assert.match(simulator.stderr, /non-device app/);
});

test('SSH-exported IPA download requires authentication and serves only complete files', { timeout: 10000 }, async (t) => {
  const directory = fixture(t);
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../templates/gate.cjs', import.meta.url))], {
    env: { ...process.env, NATIVE_SIM_GATE_PORT: String(port), NATIVE_SIM_GATE_TOKEN: 'fixture-token', NATIVE_SIM_IPA_FILE: join(directory, 'unsigned.ipa') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.kill(); }));
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); child.once('exit', code => reject(new Error('Gate exited: ' + code))); });
  const url = `http://127.0.0.1:${port}/__native-sim/unsigned.ipa`;
  assert.equal((await fetch(url)).status, 403);
  const headers = { authorization: 'Bearer fixture-token' };
  assert.equal((await fetch(url, { headers })).status, 404);
  file(directory, 'unsigned.ipa', 'fixture IPA');
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), 'fixture IPA');
  const head = await fetch(url, { headers, method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(url, { headers, method: 'POST' })).status, 405);
});
