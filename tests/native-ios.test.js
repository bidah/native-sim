import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertFrameworkProject, resolveProject } from '../src/lib/project.js';
import { resolveDevelopment } from '../src/lib/dev.js';
import { fixture, file } from './helpers.js';

const cli = fileURLToPath(new URL('../bin/native-sim.js', import.meta.url));
const template = readFileSync(new URL('../templates/native-sim.yml', import.meta.url), 'utf8');

function run(directory, ...args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: directory, encoding: 'utf8', timeout: 10000,
    env: { ...process.env, DO_NOT_TRACK: '1' },
  });
}

test('validates native projects without package.json or Podfile in both layouts', (t) => {
  for (const prefix of ['', 'ios/']) {
    for (const container of ['Hello App.xcodeproj/project.pbxproj', 'Hello App.xcworkspace/contents.xcworkspacedata']) {
      const directory = fixture(t);
      file(directory, prefix + container, '{}');
      assert.equal(assertFrameworkProject(directory, 'native').name, 'Hello App');
    }
  }
});

test('prefers ios/ and selects a workspace over its projects', (t) => {
  const directory = fixture(t);
  file(directory, 'Root.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/App.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/Dependency.xcodeproj/project.pbxproj', '{}');
  file(directory, 'ios/App.xcworkspace/contents.xcworkspacedata', '<Workspace/>');
  assert.equal(assertFrameworkProject(directory, 'native').name, 'App');
});

test('rejects missing, incomplete, and ambiguous native projects', (t) => {
  const directory = fixture(t);
  mkdirSync(join(directory, 'Empty.xcodeproj'));
  assert.throws(() => assertFrameworkProject(directory, 'native'), /No .xcodeproj or .xcworkspace/);
  file(directory, 'First.xcodeproj/project.pbxproj', '{}');
  file(directory, 'Second.xcodeproj/project.pbxproj', '{}');
  assert.throws(() => assertFrameworkProject(directory, 'native'), /Multiple Xcode/);
  file(directory, 'First.xcworkspace/contents.xcworkspacedata', '<Workspace/>');
  file(directory, 'Second.xcworkspace/contents.xcworkspacedata', '<Workspace/>');
  assert.throws(() => assertFrameworkProject(directory, 'native'), /Multiple Xcode/);
});

test('selects monorepo apps and prevents project-dir from leaving the repository', (t) => {
  const directory = fixture(t);
  file(directory, 'apps/mobile/ios/MyApp.xcodeproj/project.pbxproj', '{}');
  for (const path of ['apps/mobile', 'apps/mobile/ios']) {
    assert.equal(assertFrameworkProject(resolveProject(directory, path).directory, 'native').name, 'MyApp');
  }
  for (const path of ['../outside', 'apps/../../../outside', '/absolute', 'C:\\outside']) {
    assert.throws(() => resolveProject(directory, path), /relative to|stay inside/);
  }
});

test('keeps Expo as the default and retains React Native project requirements', (t) => {
  const directory = fixture(t);
  file(directory, 'package.json', JSON.stringify({ name: 'app', dependencies: { expo: '*' } }));
  assert.equal(assertFrameworkProject(directory).name, 'app');
  assert.throws(() => assertFrameworkProject(directory, 'react-native'), /react-native.*dependency/);
  file(directory, 'package.json', JSON.stringify({ name: 'app', dependencies: { 'react-native': '*' } }));
  assert.throws(() => assertFrameworkProject(directory, 'react-native'), /Podfile/);
  file(directory, 'ios/Podfile');
  file(directory, 'ios/App.xcodeproj/project.pbxproj', '{}');
  assert.equal(assertFrameworkProject(directory, 'react-native').name, 'app');
  assert.throws(() => assertFrameworkProject(directory, 'unknown'), /Unsupported framework/);
});

test('native Debug builds work without Metro and reject dev-url', () => {
  assert.deepEqual(resolveDevelopment({ dev: true }, 'build', 'native'), { enabled: true, url: '' });
  assert.deepEqual(resolveDevelopment({}, 'build', 'native'), { enabled: false, url: '' });
  assert.throws(() => resolveDevelopment({ 'dev-url': 'https://metro.example' }, 'build', 'native'), /--dev-url is only supported/);
  assert.throws(() => resolveDevelopment({ dev: true }, 'app', 'native'), /--dev requires build mode/);
  assert.equal(resolveDevelopment({ 'dev-url': 'https://metro.example' }, 'build', 'react-native').enabled, true);
  assert.equal(resolveDevelopment({ 'dev-url': 'exp+app://expo-development-client/?url=https://metro.example' }, 'build').enabled, true);
});

test('CLI init accepts native, upgrades the workflow, and keeps ios/ committable', (t) => {
  const directory = fixture(t);
  file(directory, 'ios/Hello.xcodeproj/project.pbxproj', '{}');
  file(directory, '.github/workflows/native-sim.yml', '# native-sim-template-version: 25\n');
  const result = run(directory, 'init', '--framework=native');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /native-sim up --framework native/);
  assert.equal(readFileSync(join(directory, '.github/workflows/native-sim.yml'), 'utf8'), template);
  assert.ok(existsSync(join(directory, '.github/native-sim/gate.cjs')));
  const ignore = readFileSync(join(directory, '.gitignore'), 'utf8');
  assert.doesNotMatch(ignore, /^ios\/$/m);
  assert.match(ignore, /^build\/$/m);
  const second = run(directory, 'init', '--framework=native');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already initialized/);
});

test('CLI init handles monorepos and preserves existing ignore rules and customized workflows', (t) => {
  const directory = fixture(t);
  file(directory, 'apps/mobile/Hello.xcodeproj/project.pbxproj', '{}');
  file(directory, '.gitignore', 'my-local-files/\n');
  const customized = template + '\n# custom workflow\n';
  file(directory, '.github/workflows/native-sim.yml', customized);
  const args = ['init', '--framework', 'native', '--project-dir', 'apps/mobile'];
  const result = run(directory, ...args);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--project-dir "apps\/mobile" --framework native/);
  assert.equal(readFileSync(join(directory, '.gitignore'), 'utf8'), 'my-local-files/\n');
  assert.equal(readFileSync(join(directory, '.github/workflows/native-sim.yml'), 'utf8'), customized);
  const forced = run(directory, ...args, '--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(readFileSync(join(directory, '.github/workflows/native-sim.yml'), 'utf8'), template);
});

test('Expo init still ignores generated ios/ and React Native init keeps it committable', (t) => {
  for (const framework of ['expo', 'react-native']) {
    const directory = fixture(t);
    file(directory, 'package.json', JSON.stringify({ dependencies: { [framework]: '*' } }));
    file(directory, 'ios/Podfile');
    file(directory, 'ios/App.xcodeproj/project.pbxproj', '{}');
    const result = run(directory, 'init', '--framework', framework);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(/^ios\/$/m.test(readFileSync(join(directory, '.gitignore'), 'utf8')), framework === 'expo');
  }
});

test('CLI rejects unsupported native options and missing projects before touching git or GitHub', (t) => {
  for (const [args, error] of [
    [['--mode=go'], /--mode go is only supported with --framework expo/],
    [['--dev-url=https://metro.example'], /--dev-url is only supported/],
    [[], /No .xcodeproj or .xcworkspace/],
  ]) {
    const directory = fixture(t);
    const result = run(directory, 'up', '--framework=native', ...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, error);
    assert.equal(existsSync(join(directory, '.git')), false);
    assert.equal(existsSync(join(directory, '.github')), false);
  }
  const result = run(fixture(t), 'init', '--framework=unknown');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--framework must be/);
});
