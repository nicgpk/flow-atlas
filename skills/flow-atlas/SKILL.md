---
name: flow-atlas
description: Capture interactive user journeys, auto-discover multi-flow web apps, export full-screen offline Atlas maps, and inspect or resolve Pin & Prompt UI feedback via CLI or MCP.
---

# Flow Atlas

Use `@ngweepk/flow-atlas` to turn running web apps into verified, interactive multi-flow maps and capture visual/DOM regressions or Pin & Prompt UI feedback.

## Quick start (zero JSON)

Start the target web app, then discover routes, interactive branches, and cross-flow links in one pass:

```sh
npx @ngweepk/flow-atlas discover http://localhost:3000 --capture
```

If source files are in the repo, include `--routes-dir .` to scan Next.js App Router, Pages Router, SvelteKit, or static HTML routes and link source files:

```sh
npx @ngweepk/flow-atlas discover http://localhost:3000 --routes-dir . --capture
```

Export a self-contained offline bird's-eye Atlas HTML file (works offline with interactive drill-down, collapsible branches, and browser-local pinning):

```sh
npx @ngweepk/flow-atlas export --all --out flow-atlas.html
```

## Record a specific branch or mobile flow

```sh
npx @ngweepk/flow-atlas record http://localhost:3000/checkout --capture
npx @ngweepk/flow-atlas record http://localhost:3000/checkout --mobile --path declined --title "Declined card" --capture
```

## Verify, baseline, and resolve UI feedback

- Capture & verify all flows (`exit 1` on mismatch): `npx @ngweepk/flow-atlas capture`
- Pin a comparison baseline: `npx @ngweepk/flow-atlas capture --save-baseline`
- Read open Pin & Prompt feedback: `npx @ngweepk/flow-atlas feedback` (or read `.flow-atlas/FEEDBACK.md`)
- Mark a pin resolved after fixing UI: `npx @ngweepk/flow-atlas feedback --resolve <pinId> --resolution "<summary>"`
- Start local stdio MCP server (`.mcp.json`): `npx @ngweepk/flow-atlas mcp` (exposes `list_feedback`, `resolve_pin`, `import_feedback`, `get_flow_summary`, `capture_flows`, `discover_app`)
