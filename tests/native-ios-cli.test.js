import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliFixture } from './cli-helpers.js';

test('native up commits checked-in Xcode sources, scaffolds, dispatches defaults, and saves the session', (t) => {
  const f = cliFixture(t);
  f.file('Hello.xcodeproj/project.pbxproj', '{}');
  const result = f.run('up', '--framework=native', '--no-open');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const inputs = f.dispatch();
  for (const [key, expected] of Object.entries({
    framework: 'native', project_dir: '.', mode: 'build', dev: 'false', dev_url: '',
    cache: 'true', scheme: '', export_app: 'false', agent_device: 'false',
    minutes: '30', runner: 'macos-26', app_url: '', app_release_asset: '',
  })) assert.equal(inputs[key], expected, key);
  assert.match(inputs.session, /^[a-f0-9]{8}$/);
  assert.match(inputs.gate_token, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(result.stdout.includes(`https://preview.example/?k=${inputs.gate_token}`));
  const session = JSON.parse(f.read('.git/native-sim-session.json'));
  assert.equal(session.session, inputs.session);
  assert.equal(session.runId, 42);
  assert.equal(session.context, 'native-sim/' + inputs.session);
  assert.equal(session.sha, f.git('rev-parse', 'HEAD'));
  assert.equal(f.git('show', 'origin/main:Hello.xcodeproj/project.pbxproj'), '{}');
  assert.match(f.git('show', 'origin/main:.github/workflows/native-sim.yml'), /native-sim-template-version: 29/);
  assert.doesNotMatch(f.read('.gitignore'), /^ios\/$/m);
});

test('native Debug monorepo up passes scheme, cache, export, agent, and stream options', (t) => {
  const f = cliFixture(t, { agentVersion: 'agent-device 0.25.3' });
  f.file('apps/My App/ios/Hello.xcworkspace/contents.xcworkspacedata', '<Workspace/>');
  const out = join(f.root, 'export folder');
  const result = f.run('up', '--framework', 'native', '--project-dir', 'apps/My App',
    '--dev', '--scheme', "App's Scheme", '--no-cache', '--export', '--out', out,
    '--agent', '--minutes', '45', '--device', 'iPhone Fixture', '--runner', 'macos-latest',
    '--fps', '15', '--quality', '0.5', '--max-dimension', '640', '--no-open');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const inputs = f.dispatch();
  for (const [key, expected] of Object.entries({
    project_dir: 'apps/My App', dev: 'true', dev_url: '', scheme: "App's Scheme",
    cache: 'false', export_app: 'true', agent_device: 'true', agent_device_version: '0.25.3',
    minutes: '45', device: 'iPhone Fixture', runner: 'macos-latest',
    video_fps: '15', video_quality: '0.5', max_dimension: '640',
  })) assert.equal(inputs[key], expected, key);
  assert.match(result.stdout, /Native iOS Debug build selected/);
  assert.doesNotMatch(result.stdout, /Metro|Dev Menu/);
  assert.match(result.stdout, /https:\/\/preview.example\/agent-device/);
  assert.ok(result.stdout.includes(`--daemon-auth-token ${inputs.gate_token}`));
  assert.equal(readFileSync(join(out, 'Hello.app.tar.gz'), 'utf8'), 'fixture archive');
  assert.equal(existsSync(join(f.app, 'apps/My App/.github')), false);
});

test('native up creates a new public repository and keeps ios/ sources in both pushes', (t) => {
  const f = cliFixture(t, { existingRepo: false, noAgent: true });
  f.file('ios/Hello.xcodeproj/project.pbxproj', '{}');
  const result = f.run('up', '--framework=native', '--public', '--repo', 'my-native-app', '--no-open');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const created = f.calls().find((call) => call[0] === 'gh' && call[1] === 'repo' && call[2] === 'create');
  assert.ok(created.includes('--public'));
  assert.ok(created.includes('my-native-app'));
  assert.equal(f.dispatch().agent_device_version, '0.20.1');
  assert.equal(f.git('show', 'origin/main:ios/Hello.xcodeproj/project.pbxproj'), '{}');
});

for (const [flag, value, key] of [
  ['--app', 'https://downloads.example/Hello.app.tar.gz', 'app_url'],
  ['--app-release', 'Hello.app.tar.gz', 'app_release_asset'],
]) {
  test(`native ${flag} dispatches prebuilt mode without requiring source files`, (t) => {
    const f = cliFixture(t);
    f.file('README.md', 'Prebuilt simulator repository');
    const result = f.run('up', '--framework=native', flag, value, '--no-open');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.dispatch().mode, 'app');
    assert.equal(f.dispatch()[key], value);
  });
}

test('native up warns for private repositories and retains existing ignore files', (t) => {
  const f = cliFixture(t, { private: true });
  f.file('Hello.xcodeproj/project.pbxproj', '{}');
  f.file('.gitignore', 'custom/\n');
  const result = f.run('up', '--framework=native', '--no-open');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /private.*macOS minutes/);
  assert.equal(f.read('.gitignore'), 'custom/\n');
});

test('native up fails authentication before initializing a repository', (t) => {
  const f = cliFixture(t, { existingRepo: false, noAuth: true });
  f.file('Hello.xcodeproj/project.pbxproj', '{}');
  const result = f.run('up', '--framework=native', '--no-open');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Not logged in/);
  assert.equal(existsSync(join(f.app, '.git')), false);
  assert.equal(existsSync(join(f.app, '.github')), false);
  assert.deepEqual(f.calls(), [['gh', 'auth', 'status']]);
});

for (const workflowExists of [false, true]) {
  test(`native feature branch dispatch ${workflowExists ? 'accepts' : 'rejects'} a workflow on the default branch`, (t) => {
    const f = cliFixture(t, { branch: 'feature/native', noDefaultWorkflow: !workflowExists });
    f.file('Hello.xcodeproj/project.pbxproj', '{}');
    f.git('add', '-A');
    f.git('commit', '-m', 'fixture');
    const result = f.run('up', '--framework=native', '--no-open');
    assert.equal(result.status, workflowExists ? 0 : 1, result.stdout + result.stderr);
    if (workflowExists) {
      const call = f.calls().find((call) => call[1] === 'workflow');
      assert.equal(call[call.indexOf('--ref') + 1], 'feature/native');
    } else {
      assert.match(result.stderr, /not on the default branch/);
      assert.equal(existsSync(join(f.root, 'dispatch.json')), false);
    }
  });
}

for (const [name, options, args, error] of [
  ['dispatch denied', { dispatchFailure: true }, [], /Could not dispatch.*permission denied/s],
  ['registration timeout', { noRegistration: true, clockMultiplier: 1000 }, [], /never registered/],
  ['run queue timeout', { noRun: true }, [], /never queued/],
  ['failed runner', { streamFailure: true }, [], /Run finished \(failure\) without publishing/],
  ['stream timeout', { streamTimeout: true, clockMultiplier: 1000 }, [], /Timed out after 45 minutes/],
  ['failed export build', { artifactFailure: true }, ['--export'], /without producing native-sim-app-/],
  ['artifact timeout', { artifactTimeout: true, clockMultiplier: 1000 }, ['--export'], /timed out waiting for artifact/],
  ['download failure', { downloadFailure: true }, ['--export'], /artifact download failed/],
]) {
  test(`native up reports ${name}`, (t) => {
    const f = cliFixture(t, options);
    f.file('Hello.xcodeproj/project.pbxproj', '{}');
    const result = f.run('up', '--framework=native', '--no-open', ...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stderr, /Unexpected mock command/);
  });
}

for (const [name, options] of [
  ['transient dispatch failure', { dispatchRetry: true }],
  ['workflow registration nudge', { registrationNudge: true, clockMultiplier: 1000 }],
]) {
  test(`native up recovers from ${name}`, (t) => {
    const f = cliFixture(t, options);
    f.file('Hello.xcodeproj/project.pbxproj', '{}');
    const result = f.run('up', '--framework=native', '--no-open');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    if (options.registrationNudge) assert.match(f.read('.github/workflows/native-sim.yml'), /native-sim-revision:/);
    else assert.equal(f.calls().filter((call) => call[1] === 'workflow').length, 2);
  });
}

for (const [name, options, valid, expected] of [
  ['valid native project', {}, true, /✓ Native iOS project.*Hello/],
  ['missing native project', {}, false, /✗ Native iOS project.*No .xcodeproj/],
  ['unauthenticated GitHub CLI', { noAuth: true }, true, /✗ gh CLI authenticated/],
]) {
  test(`doctor reports ${name}`, (t) => {
    const f = cliFixture(t, options);
    if (valid) f.file('Hello.xcodeproj/project.pbxproj', '{}');
    const result = f.run('doctor', '--framework=native');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, expected);
    assert.equal(existsSync(join(f.root, 'dispatch.json')), false);
    assert.equal(existsSync(join(f.app, '.github')), false);
  });
}
