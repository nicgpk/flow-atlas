#!/usr/bin/env node
import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';

const [command, ...args] = process.argv.slice(2);
const filename = 'flow-atlas.config.json';
const usage = [
  'flow-atlas init             Create a two-step config in this folder.',
  'flow-atlas                  Start the local viewer and capture your flow.',
  'flow-atlas --config <file>  Use a config from another folder.'
].join('\n');

if (command === 'init' && !args.length) {
  try {
    await copyFile(new URL('../templates/' + filename, import.meta.url), filename, constants.COPYFILE_EXCL);
    console.log('Created ' + filename + '. Set your app URL, selectors and expected values, then run npx flow-atlas.');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.log(filename + ' already exists. Run npx flow-atlas to use it.');
  }
} else if (command === '--help' || command === '-h') {
  console.log(usage);
} else if (command === undefined || command.startsWith('--')) {
  await import('../server.mjs');
} else {
  console.error(usage);
  process.exitCode = 1;
}
