# How to use Flow Atlas

## Style Prompt

Walk through the four-step Flow Atlas workflow in fourteen silent seconds using the redesigned Light Monotone Visual Flowboard UI: record a visual-first flow in Chromium, inspect screen-thumbnail nodes and pin a baseline on the flowboard, swipe across captures to catch visual and behavior regressions, and export one self-contained offline HTML walkthrough.

## Colors

Match `public/atlas.css` and `demo/film/`: `#f5f5f4` warm dot-grid canvas, `#ffffff` elevated cards and panels, `#111111` primary ink/buttons/active rings, `#666666` secondary text, `#141416` CLI command bar, and colored semantic status badges (`#10b981` / `#047857` verified, `#3b82f6` step, `#f59e0b` / `#b45309` branch, `#e11d48` / `#be123c` regression).

## Typography

Clean sans-serif UI typography for headings, cards, and explanations paired with `IBM Plex Mono` (`assets/ibm-plex-mono.woff2`) for CLI commands, step numbers, and observed state diffs.

## Motion

Keep the outer frame, step rail, and elapsed bar anchored. Cross-fade the four workflow stages cleanly at `3.5s`, `7.0s`, and `10.5s`, highlighting screen cards in Act 2 and sweeping the visual-diff swipe curtain across the CTA change in Act 3.
