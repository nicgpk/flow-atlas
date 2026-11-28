# Production-repo evaluation

Flow Atlas 0.1.1 verified **57 of 60 captures** against local copies of three released web apps. Every completed capture had screenshots for both paths and zero reported behavior changes on the unchanged builds. Three attempts timed out before writing a fresh report. [Per-run measurements](runs.csv)

| Released app | Journeys | Queue 5 | Queue 128 | Median at queue 128 |
| --- | --- | ---: | ---: | ---: |
| [Mozilla PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) | Turn a page, change zoom, return | 9/10 | 10/10 | 3.62 s |
| [TiddlyWiki 5.4.1](https://github.com/TiddlyWiki/TiddlyWiki5/releases/tag/v5.4.1) | Create a note, rename it or close its unchanged draft | 10/10 | 10/10 | 4.55 s |
| [SVG-Edit 7.3.3](https://github.com/SVG-Edit/svgedit/releases/tag/v.7.3.3) | Apply a layer edit, discard a replacement, finish | 8/10 | 10/10 | 4.03 s |

Each batch ran ten rounds with one capture per app concurrently. Each capture started Chromium, ran both paths in fresh contexts and wrote its evidence. The table counts a pass only when the report ID changed, both paths matched the configured steps and every frame referenced a valid JPEG. The median includes startup and both paths. The machine ran Windows x64, Node 24.22.1 and Chromium 158.0.8127.38.

One PDF.js attempt and two SVG-Edit attempts hit the 6.5-second readiness timeout. An existing report can survive this failure. Check the capture exit code and report ID before sharing it. The second batch used the same journeys and a larger connection queue on the local fixture server. Two batches on one machine cannot isolate the cause.

## What the audit caught

- **Wrong outcome.** A deliberately altered PDF viewer advanced two pages per click. Both paths captured the screen and reported expected page 2, observed page 3. Later states were unverified. Restoring the original viewer made both paths pass again.
- **Wrong branch action.** In a separate SVG-Edit control, the cancel path deliberately clicked Save. The main path passed. The alternate recorded layer `Discard me` where it expected `Draft`. Select **SVG-Edit · Wrong save action** to see the first mismatch and its screenshot. [Download the interactive graph](../../public/examples/graph-preview.html?raw=true)
- **Longer path and handoff.** A 14-page PDF journey and a three-step shortcut verified all 17 frames. The three standard walkthroughs also opened in an offline browser after their viewers stopped. All 24 frame screenshots decoded, the keyboard switched branches at 390 px and 1280 px, and the files made zero HTTP requests. [Control and export results](controls-results.json)

## Where configuration breaks down

Every configured observation must resolve at every checkpoint. Adding a draft-only title field made TiddlyWiki's home state unverified, even though that step only checked the open note. The rich-text body editor inside an iframe also blocked a configured fill. In SVG-Edit, Playwright clicked the consent control inside an open shadow root, but observing its text failed. For these releases, the passing configurations read the wiki sidebar and the drawing's layer title.

These runs exercise declared browser journeys on local release builds. A separate evaluation covers authenticated edits, persistence and branch order in Gitea and PocketBase. [Signed-in app tests](../fullstack/)

## Reproduce

Use Node 22+, Python 3.9+ and Chromium. From the repository root, install the checked-in package in a disposable consumer and prepare the release fixtures. Preparation verifies the pinned archive digests and makes a separate PDF viewer with the deliberate fault.

```sh
npm install --prefix .flow-atlas/eval/consumer ./releases/flow-atlas-0.1.1.tgz
python evaluation/production-repos/prepare.py .flow-atlas/eval/fixtures
python evaluation/production-repos/serve.py .flow-atlas/eval/fixtures/sites --queue 128
```

With the fixture server running, use a second terminal for the captures. Each command takes a new output directory. The repeat command exits with status 1 if any capture fails or reports an unexpected change.

```sh
node evaluation/production-repos/repeat.mjs .flow-atlas/eval/consumer/node_modules/flow-atlas http://127.0.0.1:8000/ .flow-atlas/eval/wide 10
node evaluation/production-repos/controls.mjs .flow-atlas/eval/consumer/node_modules/flow-atlas http://127.0.0.1:8000/ .flow-atlas/eval/controls
node evaluation/production-repos/exports.mjs .flow-atlas/eval/consumer/node_modules/flow-atlas .flow-atlas/eval/wide/projects .flow-atlas/eval/exports
```

Restart the fixture server with `--queue 5` and repeat the first command with a fresh output directory for the smaller-queue comparison. Each app's JSON file in this folder is also a standalone Flow Atlas configuration.

## Explore the captures

The examples open in the standard Flow Atlas viewer. The single HTML file includes its theme, Dagre layout engine, checks and screenshots for offline review. The two SVG-Edit captures show our test drawing, and TiddlyWiki shows our test note. [Download the production examples](../../public/examples/graph-preview.html?raw=true) · [Dagre](https://github.com/dagrejs/dagre)

```sh
npm install --prefix .flow-atlas/eval/layout esbuild@0.28.2
node evaluation/production-repos/graph/generate.mjs .flow-atlas/eval/layout public/examples/graph-preview.html .flow-atlas/eval/wide/projects/svgedit .flow-atlas/eval/wide/projects/tiddlywiki .flow-atlas/eval/controls/bad-layer
```
