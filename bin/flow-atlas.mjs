#!/usr/bin/env node
import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const filename = 'flow-atlas.config.json';
const usage = [
  'flow-atlas init                                              Create a two-step config in this folder.',
  'flow-atlas record <url> [--config <file>] [--flow <id>] [--title <name>] [--path <id>] [--mobile] [--viewport <WxH>] [--capture]',
  '                                                             Record a visual-first flow in Chromium.',
  'flow-atlas discover <url> [--config <file>] [--routes-dir <dir>] [--name <title>] [--max-pages <n>] [--max-depth <n>] [--mobile] [--viewport <WxH>] [--no-interactions] [--force] [--capture]',
  '                                                             Explore an app and synthesize a multi-flow, cross-linked config.',
  'flow-atlas [--config <file>] [--agent <preset|cmd>]          Start the local viewer and capture your flow (optionally connect Codex/Herdr/Claude CLI).',
  'flow-atlas capture [--config <file>] [--save-baseline] [flowId...]',
  '                                                             Run headless capture and exit 1 on failure.',
  'flow-atlas baseline [--config <file>] [--clear]              Pin latest capture as baseline, or clear pinned baseline.',
  'flow-atlas export [--config <file>] [--out <file>] [--flow <id>] [--case <id>] [--all]',
  '                                                             Export an offline HTML walkthrough (or full bird\'s-eye atlas with --all).',
  'flow-atlas feedback [--config <file>] [--flow <id>] [--json] [--all] [--resolve <pinId>] [--resolution <note>] [--import <url|token|file>]',
  '                                                             Print open design feedback pins, import a review link, or resolve a pin.',
  'flow-atlas mcp [--config <file>] [--print-config]            Start the local stdio MCP server (or print .mcp.json snippet).'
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
      title: { type: 'string' },
      path: { type: 'string' },
      mobile: { type: 'boolean' },
      viewport: { type: 'string' },
      capture: { type: 'boolean' },
      'save-baseline': { type: 'boolean' },
      clear: { type: 'boolean' },
      json: { type: 'boolean' },
      all: { type: 'boolean' },
      resolve: { type: 'string' },
      resolution: { type: 'string' },
      import: { type: 'string' },
      'print-config': { type: 'boolean' },
      'max-pages': { type: 'string' },
      'max-depth': { type: 'string' },
      'routes-dir': { type: 'string' },
      'no-interactions': { type: 'boolean' },
      force: { type: 'boolean' },
      name: { type: 'string' },
      agent: { type: 'string' },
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
  const recordFlags = ['title', 'path', 'mobile', 'viewport', 'capture'];
  const discoverFlags = ['max-pages', 'max-depth', 'routes-dir', 'no-interactions', 'force', 'name'];
  const baselineFlags = ['save-baseline', 'clear'];
  const feedbackFlags = ['json', 'all', 'resolve', 'resolution', 'import'];
  const mcpFlags = ['print-config'];
  if (values.help) {
    console.log(usage);
  } else if (command === 'init') {
    const extraFlags = ['config', 'portfolio', 'out', 'flow', 'case', ...baselineFlags, ...recordFlags, ...discoverFlags, ...feedbackFlags, ...mcpFlags].some(k => values[k] !== undefined);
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
  } else if (command === 'record') {
    const extraFlags = ['portfolio', 'out', 'case', ...baselineFlags, ...discoverFlags, ...feedbackFlags, ...mcpFlags].some(k => values[k] !== undefined);
    if (rest.length !== 1 || extraFlags) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const { parseViewport, recordFlow, validateRecordUrl } = await import('../lib/record.mjs');
        validateRecordUrl(rest[0]);
        parseViewport(values.viewport, Boolean(values.mobile));
        const result = await recordFlow({
          url: rest[0],
          configPath: values.config || filename,
          flowId: values.flow,
          title: values.title,
          pathId: values.path,
          mobile: Boolean(values.mobile),
          viewport: values.viewport,
          capture: Boolean(values.capture)
        });
        if (!result?.saved) {
          console.log('Recording cancelled. No files written.');
        } else {
          console.log(`Saved ${result.configPath} (flow: ${result.flowId}, branch: ${result.branchId}, ${result.stepCount} ${result.stepCount === 1 ? 'step' : 'steps'}).`);
          if (result.report) {
            const scenarios = result.report.flows.flatMap(flow => flow.scenarios);
            console.log(`${scenarios.filter(s => s.status === 'verified').length}/${scenarios.length} scenarios verified.`);
            if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
            else console.log('Next: run npx flow-atlas to open the map.');
          } else {
            console.log('Next: run npx flow-atlas to view the map, or npx flow-atlas capture to run headlessly.');
          }
        }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'discover') {
    const extraFlags = ['portfolio', 'out', 'flow', 'case', 'title', 'path', ...baselineFlags, ...feedbackFlags, ...mcpFlags].some(k => values[k] !== undefined);
    if (rest.length !== 1 || extraFlags) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const [{ discoverApp }, { parseViewport, validateRecordUrl }] = await Promise.all([
          import('../lib/discover.mjs'),
          import('../lib/record.mjs')
        ]);
        validateRecordUrl(rest[0]);
        parseViewport(values.viewport, Boolean(values.mobile));
        const maxPages = values['max-pages'] !== undefined ? Number(values['max-pages']) : undefined;
        const maxDepth = values['max-depth'] !== undefined ? Number(values['max-depth']) : undefined;
        const result = await discoverApp({
          url: rest[0],
          configPath: values.config || filename,
          routesDir: values['routes-dir'],
          name: values.name,
          maxPages,
          maxDepth,
          mobile: Boolean(values.mobile),
          viewport: values.viewport,
          includeInteractions: !values['no-interactions'],
          force: Boolean(values.force),
          capture: Boolean(values.capture),
          progress: console.log
        });
        const { summary } = result;
        console.log(`Discovered ${summary.pagesVisited} ${summary.pagesVisited === 1 ? 'page' : 'pages'} -> ${result.configPath} (${summary.flowsGenerated} flows, ${summary.totalPaths} paths, ${summary.linksCount} links).`);
        if (result.report) {
          const scenarios = result.report.flows.flatMap(flow => flow.scenarios);
          console.log(`${scenarios.filter(s => s.status === 'verified').length}/${scenarios.length} scenarios verified.`);
          if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
          else console.log('Next: run npx flow-atlas to open the bird\'s-eye Atlas.');
        } else {
          console.log('Next: run npx flow-atlas to capture and open the bird\'s-eye Atlas.');
        }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'capture') {
    if (['out', 'flow', 'case', 'clear', ...recordFlags, ...discoverFlags, ...feedbackFlags, ...mcpFlags].some(k => values[k] !== undefined)) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const [{ capture }, { openTarget }, { requestedFlows, target: project }] = await Promise.all([
          import('../lib/capture.mjs'),
          import('../lib/local.mjs'),
          import('../lib/config.mjs')
        ]);
        if (requestedFlows.some(id => !project.flows.some(flow => flow.id === id))) {
          throw Error('Available flow IDs: ' + project.flows.map(flow => flow.id).join(', '));
        }
        const target = await openTarget();
        try {
          const report = await capture({
            url: target.url,
            ids: requestedFlows.length ? requestedFlows : undefined,
            progress: console.log,
            saveBaseline: Boolean(values['save-baseline'])
          });
          const scenarios = report.flows.flatMap(flow => flow.scenarios);
          console.log(scenarios.filter(s => s.status === 'verified').length + '/' + scenarios.length + ' scenarios verified.');
          if (values['save-baseline']) console.log('Pinned baseline (' + report.captured + ').');
          if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
        } finally { target.close(); }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'baseline') {
    if (rest.length || ['out', 'flow', 'case', 'save-baseline', ...recordFlags, ...discoverFlags, ...feedbackFlags, ...mcpFlags].some(k => values[k] !== undefined)) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const { pinBaseline, unpinBaseline } = await import('../lib/capture.mjs');
        if (values.clear) {
          await unpinBaseline();
          console.log('Cleared pinned baseline.');
        } else {
          const pinned = await pinBaseline();
          console.log('Pinned baseline (' + pinned.captured + ').');
        }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'export') {
    const invalidAll = values.all && (values.flow !== undefined || values.case !== undefined);
    if (rest.length || invalidAll || [...baselineFlags, ...recordFlags, ...discoverFlags, ...feedbackFlags.filter(k => k !== 'all'), ...mcpFlags].some(k => values[k] !== undefined)) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const [{ exportWalkthrough }, { target: project }] = await Promise.all([
          import('../lib/export.mjs'),
          import('../lib/config.mjs')
        ]);
        const file = await exportWalkthrough({
          out: values.out,
          flowId: values.flow,
          caseId: values.case,
          all: Boolean(values.all),
          projectName: project.name
        });
        console.log('Exported walkthrough to ' + file);
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'feedback') {
    const invalidCombo = (values.import && (values.resolve || values.resolution !== undefined)) ||
      (values.resolution !== undefined && !values.resolve);
    if (rest.length || invalidCombo || ['out', 'case', ...baselineFlags, ...recordFlags, ...discoverFlags, ...mcpFlags].some(k => values[k] !== undefined)) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const [{ feedback: feedbackFile, target: project }, { formatFeedbackMarkdown, importPins, readFeedback, updatePin }] = await Promise.all([
          import('../lib/config.mjs'),
          import('../lib/feedback.mjs')
        ]);
        if (values.import) {
          const result = await importPins(values.import, feedbackFile, { allowFile: true });
          if (values.json) {
            console.log(JSON.stringify({ imported: result.imported, skipped: result.skipped, pins: result.pins }, null, 2));
          } else {
            console.log(`Imported ${result.imported} ${result.imported === 1 ? 'pin' : 'pins'} (${result.skipped} skipped).`);
          }
        } else if (values.resolve) {
          const patch = { status: 'resolved', ...(values.resolution !== undefined ? { resolution: values.resolution } : {}) };
          const result = await updatePin(values.resolve, patch, feedbackFile);
          if (!result) throw Error('Unknown pin ID: ' + values.resolve);
          console.log('Resolved ' + result.pin.id + '.');
        } else {
          const store = await readFeedback(feedbackFile);
          const filtered = (store.pins || []).filter(pin =>
            (!values.flow || pin.flowId === values.flow) &&
            (values.all || pin.status !== 'resolved')
          );
          if (values.json) {
            console.log(JSON.stringify({ version: store.version, updated: store.updated, pins: filtered }, null, 2));
          } else if (!filtered.length) {
            console.log(values.all ? 'No feedback pins recorded.' : 'No open feedback pins.');
          } else {
            const flowTitles = Object.fromEntries((project.flows || []).map(f => [f.id, f.title]));
            const flowSources = Object.fromEntries((project.flows || []).filter(f => Array.isArray(f.source) && f.source.length).map(f => [f.id, f.source]));
            process.stdout.write(formatFeedbackMarkdown(filtered, { includeResolved: Boolean(values.all), flowTitles, flowSources }));
          }
        }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === 'mcp') {
    if (rest.length || ['portfolio', 'out', 'flow', 'case', ...baselineFlags, ...recordFlags, ...discoverFlags, ...feedbackFlags].some(k => values[k] !== undefined)) {
      console.error(usage);
      process.exitCode = 1;
    } else {
      try {
        const { formatMcpConfigSnippet, startMcpServer } = await import('../lib/mcp.mjs');
        if (values['print-config']) {
          console.log(formatMcpConfigSnippet(values.config));
        } else {
          await startMcpServer();
        }
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  } else if (command === undefined && ['out', 'flow', 'case', ...baselineFlags, ...recordFlags, ...discoverFlags, ...feedbackFlags, ...mcpFlags].every(k => values[k] === undefined)) {
    if (values.agent) process.env.FLOW_ATLAS_AGENT = values.agent;
    await import('../server.mjs');
  } else {
    console.error(usage);
    process.exitCode = 1;
  }
}
