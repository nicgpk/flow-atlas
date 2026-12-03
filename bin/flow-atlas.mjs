#!/usr/bin/env node
import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const filename = 'flow-atlas.config.json';
const usage = [
  'flow-atlas init                                              Create a two-step config in this folder.',
  'flow-atlas [--config <file>]                                 Start the local viewer and capture your flow.',
  'flow-atlas capture [--config <file>] [flowId...]             Run headless capture and exit 1 on failure.',
  'flow-atlas export [--config <file>] [--out <file>] [--flow <id>] [--case <id>]',
  '                                                             Export an offline HTML walkthrough.'
].join('\n');

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      config: { type: 'string' },
      portfolio: { type: 'boolean' },
      out: { type: 'string' },
      flow: { type: 'string' },
      case: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: true,
    strict: true
  });
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 1;
  parsed = null;
}

if (parsed) {
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help) {
    console.log(usage);
  } else if (command === 'init') {
    const extraFlags = ['config', 'portfolio', 'out', 'flow', 'case'].some(k => values[k] !== undefined);
    if (rest.length || extraFlags) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        await copyFile(new URL('../templates/' + filename, import.meta.url), filename, constants.COPYFILE_EXCL);
        console.log('Created ' + filename + '. Set your app URL, selectors and expected values, then run npx flow-atlas.');
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        console.log(filename + ' already exists. Run npx flow-atlas to use it.');
      }
    }
  } else if (command === 'capture') {
    if (values.out !== undefined || values.flow !== undefined || values.case !== undefined) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const { runCapture } = await import('../capture.mjs');
        await runCapture();
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'export') {
    if (rest.length) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const { exportWalkthrough } = await import('../lib/export.mjs');
        const file = await exportWalkthrough({ out: values.out, flowId: values.flow, caseId: values.case });
        console.log('Exported walkthrough to ' + file);
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === undefined && values.out === undefined && values.flow === undefined && values.case === undefined) {
    await import('../server.mjs');
  } else {
    console.error(usage);
    process.exitCode = 1;
  }
}
