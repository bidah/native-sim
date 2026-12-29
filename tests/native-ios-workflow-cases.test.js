import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, file } from './helpers.js';
import { enabled, step, run } from './workflow-helpers.js';

for (const mode of ['build', 'app', 'go']) {
  for (const cache of ['true', 'false']) {
    for (const hit of ['true', 'false']) {
      test(`native workflow step conditions: mode=${mode}, cache=${cache}, hit=${hit}`, () => {
        const inputs = { framework: 'native', mode, cache, export_app: 'true', agent_device: 'true' };
        assert.equal(enabled('Install JS dependencies', inputs, hit), false);
        assert.equal(enabled('Cache npm + CocoaPods', inputs, hit), false);
        assert.equal(enabled('Fingerprint native build inputs', inputs, hit), mode === 'build' && cache === 'true');
        assert.equal(enabled('Restore cached app build', inputs, hit), mode === 'build' && cache === 'true');
        // A disabled restore step has no cache-hit output in Actions.
        const actualHit = cache === 'true' ? hit : '';
        assert.equal(enabled('Build app', inputs, actualHit), mode === 'build' && actualHit !== 'true');
        assert.equal(enabled('Save app build to cache', inputs, actualHit), mode === 'build' && cache === 'true' && actualHit !== 'true');
        assert.equal(enabled('Export app archive', inputs, hit), mode === 'build');
        assert.equal(enabled('Upload app artifact', inputs, hit), mode === 'build');
        assert.equal(enabled('Install and launch app', inputs, hit), mode === 'build');
        assert.equal(enabled('Install prebuilt app', inputs, hit), mode === 'app');
        assert.equal(enabled('Install agent-device', inputs, hit), true);
      });
    }
  }
}

test('framework-specific workflow conditions keep JS setup for Expo and React Native only', () => {
  for (const framework of ['expo', 'react-native']) {
    assert.equal(enabled('Install JS dependencies', { framework, mode: 'build' }), true);
    assert.equal(enabled('Install JS dependencies', { framework, mode: 'app' }), false);
  }
  const inputs = { framework: 'native', mode: 'build', export_app: 'false', agent_device: 'false' };
  for (const name of ['Export app archive', 'Upload app artifact', 'Install agent-device', 'Start agent-device proxy']) {
    assert.equal(enabled(name, inputs), false, name);
  }
});

test('native build replaces an old parked app and rejects successful Xcode runs producing no app', (t) => {
  const directory = fixture(t);
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  file(directory, 'build/native-sim-app/Stale.app/binary', 'stale');
  const env = `
    export SCHEME='' BUILD_CONFIGURATION=Release UDID=fixture
    npx() { return 99; }
    xcodebuild() {
      mkdir -p build/ios/Build/Products/Release-iphonesimulator/Hello.app
      printf fresh > build/ios/Build/Products/Release-iphonesimulator/Hello.app/binary
    }
  `;
  const result = run(directory, step('Build app'), env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(directory, 'build/native-sim-app/Stale.app')), false);
  assert.equal(readFileSync(join(directory, 'build/native-sim-app/Hello.app/binary'), 'utf8'), 'fresh');
  const empty = fixture(t);
  file(empty, 'Hello.xcodeproj/project.pbxproj', '{}');
  mkdirSync(join(empty, 'build/ios/Build/Products/Release-iphonesimulator'), { recursive: true });
  const noApp = run(empty, step('Build app'), env + '\nxcodebuild() { return 0; }\n');
  assert.equal(noApp.status, 1);
  assert.match(noApp.stdout, /No .app produced/);
});

test('native workflow falls back from incomplete ios/ projects to a root project', (t) => {
  const directory = fixture(t);
  file(directory, 'ios/Incomplete.xcworkspace/placeholder');
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  const result = run(directory, step('Build app'), `
    export SCHEME='' BUILD_CONFIGURATION=Release UDID=fixture
    npx() { return 99; }
    xcodebuild() {
      printf '%s\\n' "$@" > args.txt
      mkdir -p build/ios/Build/Products/Release-iphonesimulator/Hello.app
    }
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(directory, 'args.txt'), 'utf8'), /^-project\n\.\/Hello.xcodeproj\n/);
});

test('native export creates a round-trip archive, retaining resources and executable permissions', (t) => {
  const directory = fixture(t);
  file(directory, 'build/native-sim-app/Hello App.app/Hello', 'executable');
  file(directory, 'build/native-sim-app/Hello App.app/Resources/asset.txt', 'resource');
  chmodSync(join(directory, 'build/native-sim-app/Hello App.app/Hello'), 0o755);
  const result = run(directory, step('Export app archive') + '\nmkdir extracted\ntar -xzf "build/Hello App.app.tar.gz" -C extracted');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(directory, 'extracted/Hello App.app/Hello'), 'utf8'), 'executable');
  assert.equal(readFileSync(join(directory, 'extracted/Hello App.app/Resources/asset.txt'), 'utf8'), 'resource');
  if (process.platform !== 'win32') assert.ok(statSync(join(directory, 'extracted/Hello App.app/Hello')).mode & 0o111);
});

test('native export rejects empty bundles and propagates archive errors', (t) => {
  const directory = fixture(t);
  mkdirSync(join(directory, 'build/native-sim-app'), { recursive: true });
  const empty = run(directory, step('Export app archive'));
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /nothing to export/);
  file(directory, 'build/native-sim-app/Hello.app/binary', 'fixture');
  const failure = run(directory, step('Export app archive'), 'tar() { return 42; }');
  assert.equal(failure.status, 42);
});

for (const [stage, code] of [['plist', 41], ['install', 42], ['launch', 43]]) {
  test(`native install stops after a ${stage} failure`, (t) => {
    const directory = fixture(t);
    file(directory, 'build/native-sim-app/Hello.app/binary', 'fixture');
    const result = run(directory, step('Install and launch app').replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy'), `
      export CACHE_HIT=false BUILD_CONFIGURATION=Release DEV_URL='' UDID=fixture
      npx() { return 99; }
      plistbuddy() { ${stage === 'plist' ? `return ${code}` : 'echo com.example.hello'}; }
      xcrun() {
        printf '%s\\n' "$*" >> commands.txt
        if [ "$2" = '${stage}' ]; then return ${code}; fi
      }
    `);
    assert.equal(result.status, code, result.stdout + result.stderr);
    const commands = existsSync(join(directory, 'commands.txt')) ? readFileSync(join(directory, 'commands.txt'), 'utf8') : '';
    if (stage !== 'launch') assert.doesNotMatch(commands, /simctl launch/);
  });
}

test('native install rejects an empty parked-app directory', (t) => {
  const directory = fixture(t);
  mkdirSync(join(directory, 'build/native-sim-app'), { recursive: true });
  const result = run(directory, step('Install and launch app'), `
    export CACHE_HIT=false BUILD_CONFIGURATION=Release DEV_URL='' UDID=fixture
    xcrun() { echo 'Unexpected install' >&2; return 99; }
  `);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /No .app to install/);
  assert.doesNotMatch(result.stderr, /Unexpected install/);
});

for (const framework of ['expo', 'react-native']) {
  test(`${framework} Release cache hits refresh JS while Debug cache hits leave Metro in charge`, (t) => {
    for (const configuration of ['Release', 'Debug']) {
      const directory = fixture(t);
      file(directory, 'build/native-sim-app/Hello.app/binary', 'fixture');
      const result = run(directory, step('Install and launch app', { framework }).replaceAll('/usr/libexec/PlistBuddy', 'plistbuddy'), `
        export CACHE_HIT=true BUILD_CONFIGURATION=${configuration} DEV_URL='' UDID=fixture
        npx() { printf '%s\\n' "$*" > bundle.txt; }
        plistbuddy() { echo com.example.hello; }
        xcrun() { return 0; }
      `);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(join(directory, 'bundle.txt')), configuration === 'Release');
      if (configuration === 'Release') assert.match(readFileSync(join(directory, 'bundle.txt'), 'utf8'),
        framework === 'expo' ? /^expo export:embed/ : /^react-native bundle/);
    }
  });
}

for (const failingTool of ['git', 'xcodebuild']) {
  test(`native fingerprint fails when ${failingTool} cannot supply cache inputs`, (t) => {
    const directory = fixture(t);
    const result = run(directory, step('Fingerprint native build inputs'), `
      export GITHUB_WORKSPACE="$PWD" GITHUB_OUTPUT=output.txt NATIVE_SCHEME=''
      git() { ${failingTool === 'git' ? 'return 42' : 'echo tracked-tree'}; }
      xcodebuild() { ${failingTool === 'xcodebuild' ? 'return 43' : 'echo Xcode-fixture'}; }
      if ! command -v shasum >/dev/null; then shasum() { sha256sum; }; fi
    `);
    assert.equal(result.status, failingTool === 'git' ? 42 : 43, result.stdout + result.stderr);
    assert.equal(existsSync(join(directory, 'output.txt')), false);
  });
}

test('native source removals invalidate fingerprints while ignored build output does not', (t) => {
  const directory = fixture(t);
  file(directory, '.gitignore', 'build/\n');
  file(directory, 'Hello.m', 'source');
  const setup = run(directory, 'git init -q && git add -- .gitignore Hello.m');
  assert.equal(setup.status, 0, setup.stderr);
  const fingerprint = () => {
    const result = run(directory, step('Fingerprint native build inputs'), `
      export GITHUB_WORKSPACE="$PWD" GITHUB_OUTPUT=output.txt NATIVE_SCHEME=''
      xcodebuild() { echo Xcode-fixture; }
      if ! command -v shasum >/dev/null; then shasum() { sha256sum; }; fi
      : > output.txt
    `);
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(directory, 'output.txt'), 'utf8');
  };
  const initial = fingerprint();
  file(directory, 'build/output.bin', 'generated');
  assert.equal(fingerprint(), initial);
  const removed = run(directory, 'git rm -q -f -- Hello.m');
  assert.equal(removed.status, 0, removed.stderr);
  assert.notEqual(fingerprint(), initial);
});
