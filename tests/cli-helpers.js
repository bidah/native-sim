import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fixture, file } from './helpers.js';

const cli = fileURLToPath(new URL('../bin/native-sim.js', import.meta.url));
const mockGh = fileURLToPath(new URL('./support/mock-gh.cjs', import.meta.url));
const clock = fileURLToPath(new URL('./support/fast-clock.cjs', import.meta.url));

export function cliFixture(t, options = {}) {
  const root = fixture(t);
  const app = join(root, 'My Native App');
  const tools = join(root, 'tools');
  const remote = join(root, 'remote.git');
  mkdirSync(app);
  mkdirSync(tools);
  file(root, 'options.json', JSON.stringify(options));
  const env = {
    ...process.env, PATH: tools + delimiter + process.env.PATH,
    DO_NOT_TRACK: '1', NATIVE_SIM_TEST_ROOT: root,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.com',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
  };
  function git(...args) {
    const result = spawnSync('git', args, { cwd: app, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git('init', '--bare', '-b', 'main', remote);
  if (options.existingRepo !== false) {
    git('init', '-b', options.branch ?? 'main');
    git('remote', 'add', 'origin', remote);
  }
  for (const [command, script] of [['gh', mockGh], ['agent-device', mockGh]]) {
    const path = join(tools, command + (process.platform === 'win32' ? '.cmd' : ''));
    const content = process.platform === 'win32'
      ? `@"${process.execPath}" "${script}" ${command} %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' ${command} "$@"\n`;
    writeFileSync(path, content, { mode: 0o755 });
  }
  return {
    root, app, env, git,
    file: (path, content = '') => file(app, path, content),
    read: (path) => readFileSync(join(app, path), 'utf8'),
    dispatch: () => JSON.parse(readFileSync(join(root, 'dispatch.json'), 'utf8')),
    calls: () => readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse),
    run: (...args) => spawnSync(process.execPath, ['--require', clock, cli, ...args], {
      cwd: app, env, encoding: 'utf8', timeout: 20000,
    }),
  };
}
