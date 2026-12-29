// Only loaded into isolated CLI test subprocesses. Advance deadlines without
// waiting minutes for registration, queue, stream, and artifact timeout tests.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const options = JSON.parse(readFileSync(join(process.env.NATIVE_SIM_TEST_ROOT, 'options.json')));
const originalTimeout = global.setTimeout;
let now = Date.now();
Date.now = () => now;
global.setTimeout = (callback, delay, ...args) => {
  now += delay * (options.clockMultiplier ?? 1);
  return originalTimeout(callback, Math.min(delay, 1), ...args);
};
