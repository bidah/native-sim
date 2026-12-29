import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertFrameworkProject, resolveProject } from '../src/lib/project.js';
import { resolveDevelopment } from '../src/lib/dev.js';
import { parseArgs } from '../src/cli.js';
import { summarizeFlags } from '../src/lib/telemetry.js';
import { fixture, file } from './helpers.js';

test('native validation ignores unrelated or malformed JavaScript manifests', (t) => {
  const directory = fixture(t);
  file(directory, 'package.json', '{invalid JSON');
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  assert.equal(assertFrameworkProject(directory, 'native').name, 'Hello');
});

test('native validation falls back to the app root when ios/ has only incomplete containers', (t) => {
  const directory = fixture(t);
  file(directory, 'ios/Incomplete.xcworkspace/placeholder');
  file(directory, 'ios/Incomplete.xcodeproj/placeholder');
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  assert.equal(assertFrameworkProject(directory, 'native').name, 'Hello');
});

test('an incomplete workspace does not hide a valid project', (t) => {
  const directory = fixture(t);
  file(directory, 'Hello.xcworkspace/placeholder');
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  assert.equal(assertFrameworkProject(directory, 'native').name, 'Hello');
});

test('native validation skips a regular file named ios and rejects directory-shaped project markers', (t) => {
  const directory = fixture(t);
  file(directory, 'ios', 'not a directory');
  file(directory, 'Hello.xcodeproj/project.pbxproj', '{}');
  assert.equal(assertFrameworkProject(directory, 'native').name, 'Hello');
  const malformed = fixture(t);
  mkdirSync(join(malformed, 'Hello.xcodeproj/project.pbxproj'), { recursive: true });
  mkdirSync(join(malformed, 'Hello.xcworkspace/contents.xcworkspacedata'), { recursive: true });
  assert.throws(() => assertFrameworkProject(malformed, 'native'), /No .xcodeproj or .xcworkspace/);
});

test('ambiguous ios/ containers are rejected even when the root contains one app', (t) => {
  const directory = fixture(t);
  for (const name of ['ios/First', 'ios/Second', 'Root']) file(directory, name + '.xcodeproj/project.pbxproj', '{}');
  assert.throws(() => assertFrameworkProject(directory, 'native'), /Multiple Xcode/);
});

test('project-dir resolves normalized paths and in-repository directory links', (t) => {
  const directory = fixture(t);
  file(directory, 'apps/mobile/Hello.xcodeproj/project.pbxproj', '{}');
  symlinkSync(join(directory, 'apps/mobile'), join(directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of ['apps/mobile/', './apps/./mobile', 'apps\\mobile', 'linked']) {
    const project = resolveProject(directory, path);
    assert.equal(project.relativePath, 'apps/mobile');
    assert.equal(assertFrameworkProject(project.directory, 'native').name, 'Hello');
  }
  assert.equal(resolveProject(directory).relativePath, '.');
});

test('project-dir rejects links to outside the repository, missing paths, files, and invalid roots', (t) => {
  const directory = fixture(t);
  const outside = fixture(t);
  symlinkSync(outside, join(directory, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => resolveProject(directory, 'outside'), /stay inside/);
  assert.throws(() => resolveProject(directory, 'missing'), /does not exist/);
  file(directory, 'file.txt', 'not a directory');
  assert.throws(() => resolveProject(directory, 'file.txt'), /must be a directory/);
  assert.throws(() => resolveProject(join(directory, 'missing')), /Could not resolve repository root/);
  assert.equal(existsSync(join(outside, '.github')), false);
});

test('project-dir rejects empty, non-string, absolute, UNC, and traversal paths', (t) => {
  const directory = fixture(t);
  for (const path of ['', '  ', null, true, 1]) {
    assert.throws(() => resolveProject(directory, path), /needs a directory/);
  }
  for (const path of ['C:relative', 'C:/absolute', '\\\\server\\share', '/absolute']) {
    assert.throws(() => resolveProject(directory, path), /must be relative/);
  }
  for (const path of ['..', '..\\outside', './apps/../../../outside']) {
    assert.throws(() => resolveProject(directory, path), /stay inside/);
  }
});

test('native development accepts only build Debug and rejects Metro URLs in every mode', () => {
  for (const mode of ['app', 'go']) {
    assert.throws(() => resolveDevelopment({ dev: true }, mode, 'native'), /--dev requires build mode/);
    assert.throws(() => resolveDevelopment({ 'dev-url': 'https://metro.example' }, mode, 'native'), /--dev-url requires build mode/);
  }
  for (const value of ['', false, true, 'not-a-url', 'exp+app://dev', 'https://metro.example']) {
    assert.throws(() => resolveDevelopment({ 'dev-url': value }, 'build', 'native'), /--dev-url is only supported/);
  }
  assert.deepEqual(resolveDevelopment({ dev: false }, 'build', 'native'), { enabled: false, url: '' });
});

test('native CLI options parse spaced and equals syntax and preserve scheme text', () => {
  for (const args of [
    ['up', '--framework', 'native', '--project-dir', 'apps/My App', '--scheme', "App's Scheme"],
    ['up', '--framework=native', '--project-dir=apps/My App', "--scheme=App's Scheme"],
  ]) {
    const { command, flags } = parseArgs([...args, '--no-cache', '--dev', '--export', '--no-open']);
    assert.equal(command, 'up');
    assert.equal(flags.framework, 'native');
    assert.equal(flags['project-dir'], 'apps/My App');
    assert.equal(flags.scheme, "App's Scheme");
    assert.equal(flags.cache, false);
    assert.equal(flags.dev, true);
    assert.equal(flags.export, true);
    assert.equal(flags.open, false);
  }
  for (const flag of ['framework', 'project-dir', 'scheme']) {
    assert.throws(() => parseArgs(['up', '--' + flag]), /needs a value/);
    assert.throws(() => parseArgs(['up', '--' + flag, '--dev']), /needs a value/);
  }
});

test('native telemetry recognizes the framework while keeping project and scheme values private', () => {
  assert.deepEqual(summarizeFlags({ framework: 'native', 'project-dir': 'private/app', scheme: 'Private Scheme', cache: false }), {
    flag_framework: 'native', 'flag_project-dir': true, flag_scheme: true, flag_cache: false,
  });
});
