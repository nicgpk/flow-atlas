# Flow Atlas

Flow Atlas maps the paths people take through a web app. Follow the main path, take a branch and see where it rejoins. Select any step to inspect the action, the observed values and the captured screen.

## See it in nine seconds

[![A draft goes into review. The main path leads to approval. A revision branch passes through Changes requested and Back in review before rejoining at Approved.](demo/walkthrough.jpg)](demo/walkthrough.mp4)

In the review example, one click sends a draft down the revision path. The highlight follows it through resubmission to approval. [Watch the clip](demo/walkthrough.mp4) · [Editable HyperFrames source](demo/film/index.html)

## Try the map

From this checkout with Node.js 22 or later, run

```sh
npm start
```

Choose **Play walkthrough** to follow the branch, or select a step on the map to see its evidence. The review example includes saved captures and runs on its own. [Open the local demo](http://127.0.0.1:4328/)

**Share → Download HTML** gives a teammate the map, playback controls and screenshots in one file they can open offline. [Download the example walkthrough](public/examples/review-walkthrough.html?raw=true)

## Map your own project

1. Copy the starter configuration into your project as `flow-atlas.config.json`. For a running app, replace `publicDir` with `"baseURL": "http://localhost:3000/"` and use your app’s address. For a static site, point `publicDir` to its published files. [Starter configuration](examples/review/flow-atlas.config.json)
2. Pick one page. Name the values to observe, the actions to take and the expected result at each step. List the step IDs in order for the `main` path and any alternates. Shared IDs tell the map where paths split and rejoin. [Configuration guide](docs/how-it-works.md#describe-one-flow)
3. From the Flow Atlas checkout, install the capture tools and run your project.

```sh
npm install
npx playwright install chromium
npm run capture -- --config ../my-app/flow-atlas.config.json
npm start -- --config ../my-app/flow-atlas.config.json
```

Open the same local demo URL to explore your captured flows. After changing the app, use **More tools → Recheck live app** and **Compare captures** to see which steps or values changed. [Capture, recording and comparison](docs/how-it-works.md)

Run `npm test` for the model checks and `npm run test:browser` for the browser tests.
