import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { file, fixture } from './helpers.js';
import { zip } from './archive-helpers.js';
import { step, run } from './workflow-helpers.js';

const install = step('Install prebuilt app').replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy');
const prelude = `
  export UDID=fixture-device APP_URL=https://downloads.example/Hello.app.tar.gz
  export APP_RELEASE_ASSET='' APP_RELEASE_TAG=native-sim-build GITHUB_REPOSITORY=fixture/app
  curl() { cp ../../fixture-archive.bin download.bin; }
  gh() { printf '%s\\n' "$*" > ../../download-args.txt; cp ../../fixture-archive.bin download.bin; }
  plistbuddy() {
    case "$*" in
      *CFBundleSupportedPlatforms*) echo iPhoneSimulator ;;
      *CFBundleIdentifier*) echo com.example.hello ;;
      *) return 99 ;;
    esac
  }
  xcrun() { printf '%s\\n' "$*" >> ../../commands.txt; }
`;

function archive(t, format = 'tar', files = { 'Hello App.app/Info.plist': 'fixture plist', 'Hello App.app/Hello': 'binary' }) {
  const directory = fixture(t);
  if (format === 'zip') file(directory, 'fixture-archive.bin', zip(files));
  else {
    for (const [path, text] of Object.entries(files)) file(directory, 'source/' + path, text);
    const result = run(directory, 'tar -czf fixture-archive.bin -C source .');
    assert.equal(result.status, 0, result.stderr);
  }
  return directory;
}

for (const format of ['tar', 'zip']) {
  for (const source of ['url', 'release']) {
    test(`native prebuilt installs a ${format} archive from a ${source}, preserving names with spaces`, (t) => {
      const directory = archive(t, format);
      const result = run(directory, install, prelude + (source === 'release' ? "\nAPP_URL=''\nAPP_RELEASE_ASSET='Hello App.app.tar.gz'\n" : ''));
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const calls = readFileSync(join(directory, 'commands.txt'), 'utf8');
      assert.match(calls, /simctl install fixture-device .\/Hello App.app/);
      assert.match(calls, /simctl launch fixture-device com.example.hello/);
      if (source === 'release') assert.match(readFileSync(join(directory, 'download-args.txt'), 'utf8'), /release download native-sim-build --repo fixture\/app/);
    });
  }
}

for (const [name, override, expected] of [
  ['missing source', "APP_URL=''", /requires app_url or app_release_asset/],
  ['failed URL download', 'curl() { return 42; }', null],
  ['failed release download', "APP_RELEASE_ASSET=Hello.app.tar.gz\ngh() { return 42; }", /could not download.*Publish it:/s],
  ['device build', 'plistbuddy() { echo iPhoneOS; }', /targets a device, not a simulator/],
  ['invalid bundle identifier', `plistbuddy() { case "$*" in *CFBundleIdentifier*) return 42 ;; *) echo iPhoneSimulator ;; esac; }`, null],
  ['failed installation', 'xcrun() { return 42; }', null],
  ['failed launch', `xcrun() { if [ "$2" = launch ]; then return 42; fi; }`, null],
]) {
  test(`native prebuilt stops on ${name}`, (t) => {
    const directory = archive(t);
    const result = run(directory, install, prelude + '\n' + override);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    if (expected) assert.match(result.stdout, expected);
    assert.doesNotMatch(result.stdout, /Launched com.example.hello/);
  });
}

for (const [name, files, error] of [
  ['archive without an app', { 'README.txt': 'no app' }, /no .app found/],
  ['app without Info.plist', { 'Hello.app/Hello': 'binary' }, /has no Info.plist/],
]) {
  test(`native prebuilt rejects ${name}`, (t) => {
    const directory = archive(t, 'tar', files);
    const result = run(directory, install, prelude);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, error);
    assert.equal(existsSync(join(directory, 'commands.txt')), false);
  });
}

test('native prebuilt rejects unsupported and corrupt archives before installation', (t) => {
  const directory = fixture(t);
  file(directory, 'fixture-archive.bin', 'not an archive');
  const result = run(directory, install, prelude);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /unrecognised archive/);
  const corrupt = run(directory, install, prelude + `\nfile() { echo application/gzip; }\n`);
  assert.notEqual(corrupt.status, 0);
  assert.equal(existsSync(join(directory, 'commands.txt')), false);
});
