# Flow Atlas

Flow Atlas turns a journey through your web app into a map. Follow a branch and select any step to see what happened on screen.

## See it in nine seconds

[![A draft goes into review. The main path leads to approval. A revision branch passes through Changes requested and Back in review before rejoining at Approved.](demo/walkthrough.jpg)](demo/walkthrough.mp4)

A draft goes into review, takes a detour for changes and rejoins the main path at approval. [Watch the clip](demo/walkthrough.mp4) · [HyperFrames source](demo/film/index.html)

## Try the map

Download the example and open it in a browser. Choose **Play walkthrough** or select a step to see its screenshot. This is the same file a teammate gets from **Share → Download HTML**. It works offline. [Download the example map](public/examples/review-walkthrough.html?raw=true)

To explore the live demo, run `npm start` from this checkout with Node.js 22 or newer. [Open the local demo](http://127.0.0.1:4328/)

Try the same map on a real drawing or note-editing flow. Follow a branch, zoom in, or inspect the screenshot from an incorrect save. [Download the production examples](public/examples/graph-preview.html?raw=true) · [Browser app tests](evaluation/production-repos/) · [Signed-in app tests](evaluation/fullstack/)

## Map your own project

With Node.js 22 or newer, download the package into your project folder and run these commands there. [Download Flow Atlas](releases/flow-atlas-0.1.3.tgz?raw=true)

```sh
npm install -D ./flow-atlas-0.1.3.tgz
npx flow-atlas init
```

In `flow-atlas.config.json`, set your app’s URL, one action and the result you expect on screen. Start your app, then run

```sh
npx flow-atlas
```

Open the printed URL to see your first map. If capture needs a browser, run `npx playwright install chromium` once and choose **Recheck live app** under **More tools**. [Add branches, record or compare runs](docs/how-it-works.md)
