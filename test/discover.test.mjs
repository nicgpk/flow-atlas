import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadConfig, parseCliArgs, project } from '../lib/config.mjs';
import { scanStaticRoutes, synthesizeAtlasConfig } from '../lib/discover.mjs';

const exec = promisify(execFile);

test('scanStaticRoutes detects Next.js App Router, Pages Router, SvelteKit, and static HTML while ignoring dynamic/ignored dirs', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-scan-'));
  try {
    // 1. Next.js App Router
    const nextApp = join(scratch, 'next-app');
    await Promise.all([
      mkdir(join(nextApp, 'src/app/(marketing)/pricing'), { recursive: true }),
      mkdir(join(nextApp, 'src/app/blog/[slug]'), { recursive: true }),
      mkdir(join(nextApp, 'src/app/settings/billing'), { recursive: true }),
      mkdir(join(nextApp, 'node_modules/pkg/app/ignored'), { recursive: true })
    ]);
    await Promise.all([
      writeFile(join(nextApp, 'src/app/page.tsx'), 'export default function Home() {}'),
      writeFile(join(nextApp, 'src/app/(marketing)/pricing/page.tsx'), 'export default function Pricing() {}'),
      writeFile(join(nextApp, 'src/app/blog/[slug]/page.tsx'), 'export default function Post() {}'),
      writeFile(join(nextApp, 'src/app/settings/billing/page.jsx'), 'export default function Billing() {}'),
      writeFile(join(nextApp, 'node_modules/pkg/app/ignored/page.js'), '')
    ]);
    const nextRoutes = await scanStaticRoutes(nextApp);
    assert.deepEqual(nextRoutes, [
      { path: '/', source: ['src/app/page.tsx'] },
      { path: '/pricing', source: ['src/app/(marketing)/pricing/page.tsx'] },
      { path: '/settings/billing', source: ['src/app/settings/billing/page.jsx'] }
    ]);

    // 2. Pages Router
    const pagesApp = join(scratch, 'pages-app');
    await Promise.all([
      mkdir(join(pagesApp, 'pages/api'), { recursive: true }),
      mkdir(join(pagesApp, 'pages/docs'), { recursive: true })
    ]);
    await Promise.all([
      writeFile(join(pagesApp, 'pages/_app.tsx'), ''),
      writeFile(join(pagesApp, 'pages/index.tsx'), ''),
      writeFile(join(pagesApp, 'pages/about.tsx'), ''),
      writeFile(join(pagesApp, 'pages/api/health.ts'), ''),
      writeFile(join(pagesApp, 'pages/docs/[id].tsx'), ''),
      writeFile(join(pagesApp, 'pages/docs/index.tsx'), '')
    ]);
    assert.deepEqual(await scanStaticRoutes(pagesApp), [
      { path: '/', source: ['pages/index.tsx'] },
      { path: '/about', source: ['pages/about.tsx'] },
      { path: '/docs', source: ['pages/docs/index.tsx'] }
    ]);

    // 3. SvelteKit
    const skApp = join(scratch, 'svelte-app');
    await Promise.all([
      mkdir(join(skApp, 'src/routes/(app)/dashboard'), { recursive: true }),
      mkdir(join(skApp, 'src/routes/users/[id]'), { recursive: true })
    ]);
    await Promise.all([
      writeFile(join(skApp, 'src/routes/+page.svelte'), ''),
      writeFile(join(skApp, 'src/routes/(app)/dashboard/+page.svelte'), ''),
      writeFile(join(skApp, 'src/routes/users/[id]/+page.svelte'), '')
    ]);
    assert.deepEqual(await scanStaticRoutes(skApp), [
      { path: '/', source: ['src/routes/+page.svelte'] },
      { path: '/dashboard', source: ['src/routes/(app)/dashboard/+page.svelte'] }
    ]);

    // 4. Static HTML fallback
    const htmlApp = join(scratch, 'html-app');
    await mkdir(join(htmlApp, 'guides'), { recursive: true });
    await Promise.all([
      writeFile(join(htmlApp, 'index.html'), '<h1>Home</h1>'),
      writeFile(join(htmlApp, 'contact.html'), '<h1>Contact</h1>'),
      writeFile(join(htmlApp, 'guides/index.html'), '<h1>Guides</h1>')
    ]);
    assert.deepEqual(await scanStaticRoutes(htmlApp), [
      { path: '/', source: ['index.html'] },
      { path: '/contact.html', source: ['contact.html'] },
      { path: '/guides', source: ['guides/index.html'] }
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('synthesizeAtlasConfig groups flows, traces multi-step chains and branches, filters navbar clutter, and passes loadConfig', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-synth-'));
  try {
    const exploration = {
      baseURL: 'http://127.0.0.1:4100/',
      startPath: '/',
      viewport: { width: 1440, height: 900 },
      pages: [
        { path: '/', title: 'Home', depth: 0, discoveredFrom: null, states: [] },
        { path: '/pricing', title: 'Pricing', depth: 1, discoveredFrom: '/', states: [{ title: 'Annual plan', trigger: 'Annual', actions: [{ click: '[data-testid="annual"]' }] }] },
        { path: '/checkout', title: 'Checkout', depth: 1, discoveredFrom: '/pricing', states: [] },
        { path: '/checkout/confirm', title: 'Order confirmed', depth: 2, discoveredFrom: '/checkout', states: [] },
        { path: '/dashboard', title: 'Dashboard', depth: 1, discoveredFrom: '/checkout/confirm', states: [] },
        { path: '/settings', title: 'Settings', depth: 1, discoveredFrom: '/', states: [] }
      ],
      edges: [
        // Global navbar link from / -> /settings and /dashboard -> /settings (should be suppressed on >4 flows unless BFS parent)
        { from: '/', to: '/pricing', selector: 'a[href="/pricing"]', label: 'See pricing', isNav: false, kind: 'link' },
        { from: '/', to: '/settings', selector: 'nav a[href="/settings"]', label: 'Settings', isNav: true, kind: 'link' },
        { from: '/dashboard', to: '/settings', selector: 'nav a[href="/settings"]', label: 'Settings', isNav: true, kind: 'link' },
        // Content CTA transitions
        { from: '/pricing', to: '/checkout', selector: '[data-testid="buy"]', label: 'Start checkout', isNav: false, kind: 'click-nav' },
        { from: '/checkout', to: '/checkout/confirm', selector: '[data-testid="place"]', label: 'Place order', isNav: false, kind: 'click-nav' },
        { from: '/checkout/confirm', to: '/dashboard', selector: 'a[href="/dashboard"]', label: 'Go to dashboard', isNav: false, kind: 'link' }
      ]
    };

    const { config, summary } = synthesizeAtlasConfig(exploration, {
      name: 'Synth Suite',
      sourceMap: new Map([['/pricing', ['app/pricing/page.tsx']]])
    });

    assert.equal(config.name, 'Synth Suite');
    assert.deepEqual(config.viewport, { width: 1440, height: 900 });
    assert.equal(summary.flowsGenerated, 5);
    assert.equal(summary.interactionsFound, 1);

    const checkout = config.flows.find(f => f.id === 'checkout');
    assert.equal(checkout.paths[0].steps.length, 2);
    assert.deepEqual(checkout.links, [{
      to: 'dashboard',
      fromStep: 'order-confirmed',
      toStep: 'dashboard',
      label: 'Go to dashboard'
    }]);

    const pricing = config.flows.find(f => f.id === 'pricing');
    assert.deepEqual(pricing.source, ['app/pricing/page.tsx']);
    assert.equal(pricing.paths.length, 2);
    assert.equal(pricing.paths[0].id, 'main');

    // Global nav link from dashboard -> settings was filtered because totalGroups > 4 and dashboard wasn't BFS parent of settings
    const dashboard = config.flows.find(f => f.id === 'dashboard');
    assert.equal(dashboard.links, undefined);

    const cfgFile = join(scratch, 'flow-atlas.config.json');
    await writeFile(cfgFile, JSON.stringify(config, null, 2));
    const loaded = loadConfig(cfgFile);
    assert.equal(loaded.flows.length, 5);

    // Safe merge preserves existing custom flow and prunes unknown links
    const merged = synthesizeAtlasConfig(exploration, {
      existingConfig: {
        name: 'Custom App',
        baseURL: 'http://127.0.0.1:4100/',
        flows: [
          { id: 'pricing', title: 'Custom Pricing', path: '/pricing', steps: { s1: { title: 'Custom' } }, links: [{ to: 'nonexistent' }, { to: 'checkout' }] }
        ]
      },
      force: false
    });
    assert.equal(merged.config.name, 'Custom App');
    const keptPricing = merged.config.flows.find(f => f.id === 'pricing');
    assert.equal(keptPricing.title, 'Custom Pricing');
    assert.deepEqual(keptPricing.links, [{ to: 'checkout' }]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('parseCliArgs and CLI bin validate discover command and flags', async () => {
  assert.deepEqual(parseCliArgs(['discover', 'http://localhost:3000', '--max-pages', '10', '--no-interactions', '--force']), {
    command: 'discover',
    positionals: ['http://localhost:3000'],
    values: { 'max-pages': '10', 'no-interactions': true, force: true }
  });

  const cli = join(project, 'bin', 'flow-atlas.mjs');
  const { stdout: helpOut } = await exec(process.execPath, [cli, '--help'], { windowsHide: true });
  assert.match(helpOut, /flow-atlas discover <url>/);

  await assert.rejects(
    exec(process.execPath, [cli, 'discover'], { windowsHide: true }),
    /flow-atlas discover/
  );
  await assert.rejects(
    exec(process.execPath, [cli, 'discover', 'ftp://invalid.local/'], { windowsHide: true }),
    /HTTP\(S\)/
  );
});
