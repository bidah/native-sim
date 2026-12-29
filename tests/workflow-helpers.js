import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolve } from '../src/lib/proc.js';

export const workflow = readFileSync(new URL('../templates/native-sim.yml', import.meta.url), 'utf8');
const gitBash = process.platform === 'win32' && resolve('git')
  ? join(dirname(dirname(resolve('git'))), 'bin', 'bash.exe') : '';
export const bash = process.env.NATIVE_SIM_TEST_BASH || (gitBash && existsSync(gitBash) ? gitBash : 'bash');

export function block(name) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.indexOf(`      - name: ${name}`);
  assert.notEqual(start, -1, `Missing workflow step: ${name}`);
  const end = lines.findIndex((line, i) => i > start && /^      - /.test(line));
  return lines.slice(start, end === -1 ? undefined : end);
}

export function step(name, inputs = {}) {
  const lines = block(name);
  const start = lines.indexOf('        run: |');
  assert.notEqual(start, -1, `Missing workflow script: ${name}`);
  const values = {
    framework: 'native', device: 'iPhone Fixture', transport: 'http', codec: 'mjpeg',
    max_dimension: '900', video_fps: '30', video_quality: '0.7', minutes: '1', ...inputs,
  };
  const script = lines.slice(start + 1).map(line => line.slice(10)).join('\n')
    .replace(/\$\{\{ inputs\.(\w+) \}\}/g, (match, key) => values[key] ?? match);
  assert.doesNotMatch(script, /\$\{\{/, `Unresolved expression in ${name}`);
  return script;
}

// Evaluate only the checked-in Boolean if expressions used by these steps.
// The tests pass input/cache values, rather than duplicating the workflow rules.
export function enabled(name, inputs, cacheHit = 'false') {
  const condition = block(name).find(line => line.startsWith('        if: '))?.slice(12);
  if (!condition) return true;
  const expression = condition.replace(/\.([A-Za-z_][\w-]*)/g, (_, key) => `[${JSON.stringify(key)}]`);
  return Boolean(Function('inputs', 'steps', `return (${expression});`)(
    inputs, { appcache: { outputs: { 'cache-hit': cacheHit } } },
  ));
}

export function run(directory, script, prelude = '') {
  return spawnSync(bash, ['-s'], {
    cwd: directory, encoding: 'utf8', timeout: 20000, input: `${prelude}\n${script}\n`,
  });
}
