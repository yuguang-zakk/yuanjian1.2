# PPT Optimization Plan (Items 2, 3, 4, 5 + Z-Layer)

## Goals
- Keep interaction latency and autosave overhead low when slide/element counts scale.
- Keep UX simple and Canva-like: direct manipulation, fast navigation, clear layer control.
- Ensure editing actions are reversible and predictable.

## Scope
- Item 2: history and commit strategy for high-frequency edits.
- Item 3: deck file indexing/cache in Electron handler.
- Item 4: slide thumbnail/grid rendering cost reduction.
- Item 5: selection and edit operation throughput (multi-select + clipboard).
- Z-layer: explicit layer panel to inspect and control stacking order.

## Optimization Order
1. Item 3 first: eliminate repeated disk scans to reduce baseline latency.
2. Item 2 second: avoid excessive save/history churn from drag/text/pen operations.
3. Item 5 third: make multi-element operations efficient and consistent.
4. Item 4 fourth: virtualize filmstrip/grid to cap render work.
5. Z-layer panel in parallel with Item 5 (same selection/reorder primitives).

## Implementation Summary
- Backend deck index cache:
  - Added in-memory index with freshness policy and force-refresh fallback.
  - Incremental index updates on write/rename/delete to avoid full scans.
- Transient commit + history:
  - Drag/resize/pen/text-live-edit paths use non-persist updates.
  - Pointer-up finalizes as a single history/save commit.
  - Added undo/redo stacks and keyboard bindings.
- Multi-selection and clipboard:
  - Shift/Cmd/Ctrl toggle selection.
  - Copy/Cut/Paste/Duplicate operate on selected set.
  - Arrow-key nudge moves selected set.
- Z-layer controls:
  - Added layer panel listing all elements on active slide.
  - Supports bring forward/backward and send front/back.
  - Layer row click selects/toggles target element.
- Virtualized slide surfaces:
  - Filmstrip uses horizontal windowing.
  - Grid view uses row/column virtual windowing.
  - Reduced thumbnail rerender scope to visible windows.

## Acceptance Criteria
- Dragging/resizing/pen/text typing no longer triggers save per frame.
- Undo/redo works for both discrete and transient interactions.
- Multi-select actions (delete/copy/cut/paste/duplicate/reorder) affect full selection.
- Layer panel accurately reflects top-to-bottom order and can reorder deterministically.
- Filmstrip/grid remain responsive with large slide counts (windowed rendering).

## Test Plan
### Automated checks
- `npm run build`
  - Validate TS + bundling after editor/backend changes.
- `npm run test:notebook-index`
  - Regression check for existing index-related test harness.
- `node scripts/pdfviewer-cli.cjs doctor --timeout 90000 --scenario draw --pretty`
  - Smoke test app startup/renderer health.

### Manual functional checks
1. Undo/redo:
  - Draw pen stroke, move element, edit text live, then undo/redo each sequence.
  - Verify one undo step per completed gesture.
2. Multi-select:
  - Shift-click 3 elements, run delete/copy/cut/paste/duplicate.
  - Verify all selected items are affected and selection updates correctly.
3. Z-layer panel:
  - Open Layers, select element from list, move front/back/forward/backward.
  - Verify stage overlap order changes exactly as requested.
4. Virtualized navigation:
  - Create high slide count deck (100+).
  - Scroll filmstrip and grid rapidly; verify no visible hitching and selection remains correct.
5. Autosave behavior:
  - Perform long drag and text typing burst.
  - Verify save status does not thrash each frame and final save commits.

## Follow-up Metrics (recommended)
- Deck open latency p50/p95 (cold and warm index).
- Stage interaction frame time under 50/100/200 elements.
- Filmstrip/grid scroll FPS at 100/300 slides.
- Undo/redo operation latency for single vs multi-selection edits.
