// This executable never contacts GitHub. Unexpected commands fail closed.
const { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const root = process.env.NATIVE_SIM_TEST_ROOT;
if (!root) throw new Error('NATIVE_SIM_TEST_ROOT is required');
const options = JSON.parse(readFileSync(join(root, 'options.json')));
const [command, ...args] = process.argv.slice(2);
appendFileSync(join(root, 'calls.jsonl'), JSON.stringify([command, ...args]) + '\n');
const output = (value) => { console.log(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(0); };
const fail = (message) => { console.error(message); process.exit(1); };
const dispatch = () => JSON.parse(readFileSync(join(root, 'dispatch.json')));
const git = (...arguments_) => {
  const result = spawnSync('git', arguments_, { encoding: 'utf8' });
  if (result.status) fail(result.stderr);
};
function count(name) {
  const path = join(root, name + '.count');
  const value = existsSync(path) ? Number(readFileSync(path, 'utf8')) + 1 : 1;
  writeFileSync(path, String(value));
  return value;
}
if (command === 'agent-device' && args[0] === '--version') {
  if (options.noAgent) fail('not installed');
  output(options.agentVersion ?? 'agent-device 0.20.1');
}
if (command !== 'gh') fail('Unexpected executable');
if (args[0] === 'auth') options.noAuth ? fail('not authenticated') : output('');
if (args[0] === 'repo' && args[1] === 'view') {
  if (options.existingRepo === false && !existsSync(join(root, 'created'))) fail('no remote');
  if (args.includes('nameWithOwner')) output('fixture/native-app');
  if (args.includes('visibility')) output(options.private ? 'PRIVATE' : 'PUBLIC');
  output(`fixture/native-app (${options.private ? 'PRIVATE' : 'PUBLIC'})`);
}
if (args[0] === 'repo' && args[1] === 'create') {
  git('remote', 'add', 'origin', join(root, 'remote.git'));
  git('push', '-u', 'origin', 'main');
  writeFileSync(join(root, 'created'), 'yes');
  output('');
}
if (args[0] === 'workflow' && args[1] === 'run') {
  if (options.dispatchFailure) fail('permission denied');
  if (options.dispatchRetry && count('dispatch') === 1) fail('workflow not found (404)');
  const inputs = {};
  args.forEach((arg, i) => {
    if (arg !== '-f') return;
    const value = args[i + 1];
    const separator = value.indexOf('=');
    inputs[value.slice(0, separator)] = value.slice(separator + 1);
  });
  writeFileSync(join(root, 'dispatch.json'), JSON.stringify(inputs));
  output('');
}
if (args[0] === 'api') {
  const path = args[1];
  if (path === 'user') output('fixture-user');
  if (path === 'repos/fixture/native-app') output({ default_branch: 'main' });
  if (path.includes('/contents/')) options.noDefaultWorkflow ? fail('404') : output({});
  if (path.endsWith('/actions/workflows')) {
    const attempt = count('registration');
    const workflows = options.noRegistration || (options.registrationNudge && attempt === 1)
      ? [] : [{ path: '.github/workflows/native-sim.yml' }];
    output({ workflows });
  }
  if (path.endsWith('/statuses')) output(options.streamFailure || options.streamTimeout ? [] : [{
    context: 'native-sim/' + dispatch().session, state: 'success', target_url: 'https://preview.example/',
  }]);
  if (path.endsWith('/artifacts')) output({ artifacts: options.artifactFailure || options.artifactTimeout ? [] : ['app', 'ipa'].map(kind => ({
    id: kind === 'app' ? 123 : 124, name: 'native-sim-' + kind + '-' + dispatch().session, expired: false,
  })) });
}
if (args[0] === 'run' && args[1] === 'list') output(options.noRun ? [] : [{
  databaseId: 42, displayTitle: 'native-sim ' + dispatch().session,
  url: 'https://github.com/fixture/native-app/actions/runs/42',
}]);
if (args[0] === 'run' && args[1] === 'view') output({
  status: options.streamFailure || options.artifactFailure ? 'completed' : 'in_progress', conclusion: 'failure',
});
if (args[0] === 'run' && args[1] === 'download') {
  if (options.downloadFailure) fail('artifact download failed');
  const directory = args[args.indexOf('-D') + 1];
  mkdirSync(directory, { recursive: true });
  const ipa = args[args.indexOf('-n') + 1].startsWith('native-sim-ipa-');
  writeFileSync(join(directory, ipa ? 'unsigned.ipa' : 'Hello.app.tar.gz'), ipa ? 'fixture IPA' : 'fixture archive');
  output('');
}
fail('Unexpected mock command: ' + args.join(' '));
