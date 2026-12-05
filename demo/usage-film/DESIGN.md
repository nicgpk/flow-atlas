# How to use Flow Atlas

## Style Prompt

Walk through the four-step Flow Atlas workflow in fourteen silent seconds: record a visual-first flow in Chromium, capture and pin a baseline on the map, compare a later run against that pinned baseline, and export a self-contained offline HTML walkthrough.

## Colors

Match `demo/film/` and `public/atlas.css`: `#101010` canvas, `#191919` panels, `#202020` raised surfaces, `#f2f2f2` active reverse-video highlights and text, `#b8b8b8` captions and secondary lines, `#777777` structural rules, `#edce89` recorder HUD indicator, and state markers (`#82878e` start, `#7188a4` step, `#a17d48` branch, `#6f8c78` verified finish, `#c97b84` mismatch).

## Typography

IBM Plex Mono (`assets/ibm-plex-mono.woff2`), square corners, crisp hairline borders, and reverse-video active state transitions.

## Motion

Keep the outer frame, step rail, and elapsed bar anchored. Cross-fade the four workflow stages cleanly at `3.5s`, `7.0s`, and `10.5s` so every command and UI control remains easy to read without camera drift.
