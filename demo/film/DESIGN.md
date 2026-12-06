# Flow Atlas walkthrough

## Style Prompt

Show the full-bleed Light Monotone Visual Flowboard in nine silent seconds. Five screen-thumbnail cards sit on an edge-to-edge warm dot-grid canvas with floating FigJam/Linear-style controls (branch pills, Screens/Compact toggle, zoom bar) and a synchronized bottom-right glass Step Dock. Solid connectors with floating action pills trace the active revision branch, while a dashed connector shows the direct route to approval.

## Colors

Use `#f5f5f4` for the dot-grid canvas, `#ffffff` for elevated cards and panels, `#111111` for active rings, connectors, primary labels, and ink, `#666666` / `#8a8a8a` for secondary metadata, and `#e5e5e4` / `#d4d4d2` for hairline borders.

Keep status and state indicators semantic and colored: neutral ring (`#9ca3af`) at Draft, blue dot (`#3b82f6`) at review steps, amber diamond and branch badge (`#f59e0b` / `#b45309`) at Changes requested, and emerald finish dot (`#10b981`) and verified badges (`#047857`) at Approved.

## Typography

Use clean sans-serif UI typography for headings, cards, and dock copy, reserving `IBM Plex Mono` (`assets/ibm-plex-mono.woff2`) for step numbers (`01`–`05`), state deltas, zoom readout, and kickers.

## Evidence and motion

All five screenshots, titles, transitions, and status checks come from the starter flow's saved capture ([Saved checkpoints](../../examples/review/saved/report.json)). Keep every card anchored in its final position while the active focus ring, bottom-right glass Step Dock, and bottom caption advance together through all five steps.

## What NOT to Do

Keep the camera still and the film silent. Leave the fork and its rejoin visible through the final frame.
