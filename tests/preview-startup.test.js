import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './helpers.js';
import { step, run, workflow } from './workflow-helpers.js';

const tools = `
  export SERVE_SIM_PACKAGE='https://github.com/bidah/serve-sim/releases/latest/download/serve-sim.tgz' PREVIEW_PORT=3200
  export TURN_KEY_ID='' TURN_KEY_TOKEN='' TURN_URL='' TURN_USERNAME='' TURN_CREDENTIAL='' STUN_URL=''
  trap 'if [ -n "\${SERVE_SIM_PID:-}" ]; then kill "$SERVE_SIM_PID" 2>/dev/null || true; fi' EXIT
  nohup() { "$@"; }
  curl() { test -s preview-args.txt; }
  sleep() { if [ "$1" != 25 ]; then command sleep 0.02; fi; }
`;

test('preview uses the bidah fork without the public-host flag and preserves MJPEG arguments', (t) => {
  const directory = fixture(t);
  assert.match(workflow, /SERVE_SIM_PACKAGE: https:\/\/github.com\/bidah\/serve-sim\/releases\/latest\/download\/serve-sim.tgz/);
  const result = run(directory, step('Start serve-sim'), tools + `
    npx() {
      case "$*" in *--help*) echo 'Usage: serve-sim [--port]'; return 0 ;; esac
      printf '%s\\n' "$@" > preview-args.tmp
      mv preview-args.tmp preview-args.txt
      while true; do command sleep 0.1; done
    }
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const args = readFileSync(join(directory, 'preview-args.txt'), 'utf8').split('\n');
  assert.equal(args.includes('--allow-any-host-when-insecure'), false);
  assert.ok(args.includes('--mjpeg-fps'));
  assert.equal(args.includes('--detach'), false);
});

test('a serve-sim CLI that fails to load stops before launch or readiness polling', (t) => {
  const result = run(fixture(t), step('Start serve-sim'), tools + `
    npx() { echo 'fixture CLI load failure' >&2; return 42; }
    curl() { echo 'Unexpected readiness polling' >&2; return 99; }
  `);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Could not load the serve-sim CLI/);
  assert.doesNotMatch(result.stderr, /Unexpected readiness/);
});

test('serve-sim startup reports an exited process without exhausting the readiness loop', (t) => {
  const result = run(fixture(t), step('Start serve-sim'), tools + `
    npx() {
      case "$*" in *--help*) echo 'Usage: serve-sim [--port]'; return 0 ;; esac
      echo 'fixture startup failure' >&2
      return 42
    }
    curl() { return 1; }
  `);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /exited before readiness/);
  assert.match(result.stderr, /fixture startup failure/);
});
