import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixture, file } from './helpers.js';
import { step, run } from './workflow-helpers.js';

// Execute the generated workflow scripts with mock tools, never a local iOS build.
const buildTools = `
export SCHEME='' BUILD_CONFIGURATION=Release UDID=fixture-device
npx() { echo 'Unexpected JS command' >&2; return 99; }
xcodebuild() {
  printf '%s\\n' "$@" > xcode-args.txt
  mkdir -p "build/ios/Build/Products/$BUILD_CONFIGURATION-iphonesimulator/Hello.app"
  printf fixture > "build/ios/Build/Products/$BUILD_CONFIGURATION-iphonesimulator/Hello.app/binary"
}
`;

test('native workflow builds project and workspace layouts, preserving paths with spaces', (t) => {
  for (const layout of [
    'ios/Hello App.xcodeproj/project.pbxproj', 'Hello App.xcodeproj/project.pbxproj',
    'ios/Hello App.xcworkspace/contents.xcworkspacedata', 'Hello App.xcworkspace/contents.xcworkspacedata',
  ]) {
    const directory = fixture(t);
    file(directory, layout, '{}');
    const result = run(directory, step('Build app'), buildTools);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const args = readFileSync(join(directory, 'xcode-args.txt'), 'utf8').trim().split('\n');
    assert.equal(args[0], layout.includes('.xcworkspace') ? '-workspace' : '-project');
    assert.equal(args[1], (layout.startsWith('ios/') ? '' : './') + layout.slice(0, layout.lastIndexOf('/')));
    assert.equal(args[args.indexOf('-scheme') + 1], 'Hello App');
    assert.equal(args[args.indexOf('-sdk') + 1], 'iphonesimulator');
    assert.equal(args[args.indexOf('-destination') + 1], 'id=fixture-device');
    assert.ok(args.includes('CODE_SIGNING_ALLOWED=NO'));
    assert.equal(readFileSync(join(directory, 'build/native-sim-app/Hello.app/binary'), 'utf8'), 'fixture');
  }
});

test('native workflow prefers ios/ and workspaces and preserves a custom scheme', (t) => {
  const directory = fixture(t);
  file(directory, 'Root.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/Hello App.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/Dependency.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/Hello App.xcworkspace/contents.xcworkspacedata', '<Workspace/>');
  const result = run(directory, step('Build app'), buildTools + `\nSCHEME="App's Debug Scheme"\nBUILD_CONFIGURATION=Debug\n`);
  assert.equal(result.status, 0, result.stderr);
  const args = readFileSync(join(directory, 'xcode-args.txt'), 'utf8').split('\n');
  assert.deepEqual(args.slice(0, 4), ['-workspace', 'ios/Hello App.xcworkspace', '-scheme', "App's Debug Scheme"]);
  assert.equal(args[args.indexOf('-configuration') + 1], 'Debug');
});

test('native workflow rejects missing, incomplete, and ambiguous projects before building', (t) => {
  for (const layouts of [[], ['Empty.xcodeproj/placeholder'],
    ['ios/First.xcodeproj/project.pbxproj', 'ios/Second.xcodeproj/project.pbxproj'],
    ['First.xcworkspace/contents.xcworkspacedata', 'Second.xcworkspace/contents.xcworkspacedata'],
  ]) {
    const directory = fixture(t);
    for (const layout of layouts) file(directory, layout, '{}');
    const result = run(directory, step('Build app'), buildTools);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /No .xcodeproj or .xcworkspace|Multiple Xcode/);
    assert.equal(existsSync(join(directory, 'xcode-args.txt')), false);
  }
});

test('Expo and React Native still install pods and build a workspace', (t) => {
  for (const framework of ['expo', 'react-native']) {
    const directory = fixture(t);
    const result = run(directory, step('Build app', { framework }), buildTools + `
      npx() {
        printf '%s\\n' "$*" >> js-commands.txt
        mkdir -p ios/Hello.xcworkspace
      }
    `);
    assert.equal(result.status, 0, result.stderr);
    const commands = readFileSync(join(directory, 'js-commands.txt'), 'utf8');
    assert.match(commands, /pod-install ios/);
    assert.equal(commands.includes('expo prebuild'), framework === 'expo');
    assert.match(readFileSync(join(directory, 'xcode-args.txt'), 'utf8'), /^-workspace\n/);
  }
});

test('native build failures propagate without packaging an app', (t) => {
  const directory = fixture(t);
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  const result = run(directory, step('Build app'), buildTools + '\nxcodebuild() { return 42; }\n');
  assert.equal(result.status, 42, result.stderr);
  assert.equal(existsSync(join(directory, 'build/native-sim-app')), false);
});

test('native fingerprint changes with source, resources, local packages, Xcode, and scheme', (t) => {
  const directory = fixture(t);
  file(directory, 'apps/mobile/Hello.xcodeproj/project.pbxproj', '{}');
  file(directory, 'apps/mobile/ContentView.swift', 'struct ContentView {}');
  file(directory, 'Packages/Shared/Model.swift', 'struct Model {}');
  const setup = run(directory, 'git init -q && git add -- apps Packages');
  assert.equal(setup.status, 0, setup.stderr);
  function fingerprint(scheme = '', version = 'Xcode fixture 1') {
    const result = run(directory, 'cd apps/mobile\n' + step('Fingerprint native build inputs'), `
      export GITHUB_WORKSPACE="$PWD" GITHUB_OUTPUT="$PWD/fingerprint-output.txt"
      export NATIVE_SCHEME='${scheme}'
      xcodebuild() { printf '%s\\n' '${version}'; }
      npx() { echo 'Unexpected JS command' >&2; return 99; }
      # Git Bash provides sha256sum rather than macOS's shasum.
      if ! command -v shasum >/dev/null; then
        shasum() { test "$*" = '-a 256' && sha256sum; }
      fi
      : > "$GITHUB_OUTPUT"
    `);
    assert.equal(result.status, 0, result.stderr);
    const hash = readFileSync(join(directory, 'fingerprint-output.txt'), 'utf8').trim();
    assert.match(hash, /^hash=[a-f0-9]{64}$/);
    return hash;
  }
  let previous = fingerprint();
  assert.equal(fingerprint(), previous);
  assert.notEqual(fingerprint('OtherScheme'), previous);
  assert.notEqual(fingerprint('', 'Xcode fixture 2'), previous);
  for (const path of ['apps/mobile/ContentView.swift', 'apps/mobile/Assets/image.txt', 'Packages/Shared/Model.swift']) {
    file(directory, path, 'changed');
    const staged = spawnSync('git', ['add', '--', path], { cwd: directory, encoding: 'utf8' });
    assert.equal(staged.status, 0, staged.stderr);
    const next = fingerprint();
    assert.notEqual(next, previous);
    previous = next;
  }
});

test('native cached Release and Debug apps install and launch without JavaScript bundling', (t) => {
  for (const configuration of ['Release', 'Debug']) {
    const directory = fixture(t);
    file(directory, 'build/native-sim-app/Hello.app/binary', 'fixture');
    const result = run(directory, step('Install and launch app').replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy'), `
      export CACHE_HIT=true BUILD_CONFIGURATION=${configuration} DEV_URL='' UDID=fixture-device
      npx() { echo 'Unexpected bundling' >&2; return 99; }
      plistbuddy() { echo com.example.hello; }
      xcrun() { printf '%s\\n' "$*" >> simctl-commands.txt; }
    `);
    assert.equal(result.status, 0, result.stderr);
    const commands = readFileSync(join(directory, 'simctl-commands.txt'), 'utf8');
    assert.match(commands, /simctl install fixture-device/);
    assert.match(commands, /simctl launch fixture-device com.example.hello/);
    assert.doesNotMatch(result.stdout, /Metro|Development launcher/);
  }
});

test('workflow dispatch rejects native Expo Go and Metro options', (t) => {
  for (const [framework, mode, devUrl, status] of [
    ['native', 'build', '', 0], ['native', 'app', '', 0], ['native', 'go', '', 1],
    ['native', 'build', 'https://metro.example', 1], ['unknown', 'build', '', 1], ['expo', 'go', '', 0],
  ]) {
    const result = run(fixture(t), step('Validate framework'), `export FRAMEWORK='${framework}' MODE='${mode}' DEV_URL='${devUrl}'`);
    assert.equal(result.status, status, result.stdout + result.stderr);
  }
});
