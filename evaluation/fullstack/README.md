# Signed-in app stress test

Flow Atlas 0.1.3 verified **60 of 60 paths and all 450 checkpoints** on two locally hosted releases. Every checkpoint had a valid screenshot. Each app’s API independently confirmed the saved data in every round. [Per-run measurements and controls](results.json)

| Released app | Three paths per capture | Captures | Checkpoints | Median capture |
| --- | --- | ---: | ---: | ---: |
| [Gitea 28.4.0](https://github.com/go-gitea/gitea/releases/tag/v28.4.0) | Approve a private issue, request a revision, or rename and close it | 10/10 | 220/220 | 10.55 s |
| [PocketBase 0.40.6](https://github.com/pocketbase/pocketbase/releases/tag/v0.40.6) | Approve a record, keep editing after a discard prompt, or discard a draft | 10/10 | 230/230 | 9.02 s |

Each of ten rounds ran one capture per app concurrently. Each path signed in with fresh browser storage. Gitea received a new issue per round. PocketBase started each round with one seeded record. The harness checked the CLI exit code, a fresh report ID, ordered checkpoints, screenshot hashes and final database values through the APIs. Both apps reported zero behavior changes across the nine repeat comparisons. Timings include browser startup and all three paths. The host ran Windows x64, Node 24.22.1 and Chromium 158.0.8127.38. The measurements cover two concurrent functional audits on loopback.

## What failed

| Experiment | First difference | Independent result |
| --- | --- | --- |
| Gitea clicked **Comment** instead of **Close with Comment** | Expected **Closed**, observed **Open**. The next two steps were unverified. | The closing note existed. The issue was still open. |
| PocketBase saved a draft after the discard prompt | A search for the discarded title returned **1** match, expected **0**. The last step was unverified. | The unwanted record existed in SQLite, as confirmed through the records API. |
| PocketBase ran the discard path before the guide was created | An assertion on the whole collection expected **3** rows and found **2**. | The discard succeeded. Filtering for the draft itself found **0** matches and all 23 checkpoints passed in the reordered run. |

The pilots also exposed two selector issues. Gitea’s issue list has three links to the same issue, and saving an issue title can replace the page during a screenshot. The measured journey selects the title link and waits for the renamed heading before typing the closing note. PocketBase retains dismissed prompt text in the DOM. The audit reads the dialog whose state is open. [Journey definitions](journeys.mjs)

## Explore the map

The saved walkthrough includes the passing Gitea run and the PocketBase wrong-save control. Select **Discard a draft**, then **Discard and find the draft** to inspect the unexpected record. At 390 and 1280 px, all six paths were reachable, all 44 available screenshots decoded offline, and the chart had no overlapping nodes or clipped default labels. The smallest desktop label measured 12.9 px at the default zoom and 7.1 px with **Fit**. [Download the offline walkthrough](walkthrough.html?raw=true)

## Reproduce

Use Node 22+, Python 3.9+, Git, Chromium and the Gitea and PocketBase releases linked above. Run these commands from the repository root with fresh output directories. The fixture process creates two loopback servers, SQLite databases and temporary sign-in credentials.

```sh
npm install --prefix .flow-atlas/fullstack/consumer ./releases/flow-atlas-0.1.3.tgz
python evaluation/fullstack/fixtures.py /path/to/gitea /path/to/pocketbase .flow-atlas/fullstack/servers
```

In a second terminal, run the ten paired captures and four controls. Stop the fixture process with Ctrl+C when it finishes.

```sh
node evaluation/fullstack/run.mjs .flow-atlas/fullstack/consumer/node_modules/flow-atlas .flow-atlas/fullstack/servers/session.json .flow-atlas/fullstack/results 10
```

To rebuild the walkthrough and check its geometry and screenshots offline, use the same output directories.

```sh
npm install --prefix .flow-atlas/fullstack/layout esbuild@0.28.2
node evaluation/production-repos/graph/generate.mjs .flow-atlas/fullstack/layout .flow-atlas/fullstack/walkthrough.html .flow-atlas/fullstack/results/gitea .flow-atlas/fullstack/results/pocketbase-wrong-action
node evaluation/fullstack/map.mjs .flow-atlas/fullstack/consumer/node_modules/flow-atlas .flow-atlas/fullstack/walkthrough.html
```

The Windows x64 Gitea executable used here had SHA-256 `f67cfc9179dbcf43d730622df5006ee2fa64f626422c734cea89af50f7ad7cc3`. The PocketBase Windows x64 ZIP had SHA-256 `33a2a1d255cadded77346fc7f5de37dca21ba4bad0d9cae0235a50b3b703d6d9`.
