# Architecture

## Overview
The app is an Electron + React renderer paired with a Node/Electron main process. PDF rendering, annotation, and UI live in the renderer. Filesystem access and persistence are handled through IPC handlers in the main process.

## Processes

### Electron main
- Registers IPC handlers in `electron/handlers/*`.
- Notebook storage uses JSON files under `localfolder/` via `electron/handlers/notebook.ts`.

### Renderer
- React UI for PDF viewing, annotation, and notebook editing.
- Blocksuite (AFFiNE) editor is embedded for notebook and comment editing.

## Notebook System

### Document model
- Notebook docs are Blocksuite `Doc` instances with a page root and a default note block.
- `createEmptyDoc()` from `@blocksuite/presets` builds the schema and initializes page + note blocks.

### Storage
- Notes are stored as JSON files under `localfolder/` by ID.
- `notebookWrite` stores two representations:
  - `snapshot`: a Blocksuite document snapshot.
  - `yjsUpdate`: a base64-encoded Yjs update for fast incremental persistence.
- See `electron/handlers/notebook.ts` for read/write logic and file migration.

### Editor integration
- `NotebookEditor` attaches an `AffineEditorContainer` in page mode.
- BlockSuite effects are initialized once via `@blocksuite/blocks/effects` and `@blocksuite/presets/effects`.

### Markdown paste behavior
- The Blocksuite clipboard prioritizes `text/html` over `text/plain`. The HTML adapter does not parse tables.
- A notebook/comment override registers a Markdown-first adapter for `text/plain` to preserve tables and structure when the pasted text looks like Markdown.
- Implementation lives in `src/blocksuite/clipboard.ts`.

### Slash menu and block actions
- Slash menu widget lives in `vendor/blocksuite/packages/blocks/src/root-block/widgets/slash-menu/`.
- Menu items are grouped from the config and support fuzzy search with aliases and nested submenus.
- Block drag handles are enabled through page root widgets to allow moving blocks once content is split into blocks.
- Callout blocks are provided by the local Blocksuite fork in `vendor/blocksuite/packages/blocks/src/callout-block/` and registered via the Blocksuite specs/effects pipeline.

## PDF Comments

### Storage
- Comments for a PDF are stored as sidecar JSON files under `localfolder/.pdfcomment/`.
- Each comment stores a Blocksuite snapshot for its content.

### Editor integration
- `CommentEditor` embeds the same Blocksuite editor as the notebook, but only for the active comment modal.

## PDF Viewer

### Rendering stack
- `PDFViewer` (`src/components/PDFViewer/index.tsx`) owns zoom state, snapshot overlay, and the virtualized list.
- `VirtualizedList` (`src/components/PDFViewer/VirtualizedList.tsx`) uses `react-window` to render only the visible pages (+ overscan).
- Each row renders `PageWrapper` (`src/components/PDFViewer/PageWrapper.tsx`) by default:
  - Two `.page-backup-canvas` elements act as a double buffer so the viewer always has a last-good bitmap to show while `react-pdf` re-renders.
  - `react-pdf` `<Page>` is still mounted for the text layer (selection). Its canvas is usually hidden once backups exist.
  - `data-has-backup` is kept in sync as soon as a backup bitmap exists to prevent transient backup/pdf-canvas overlap during fast zoom sequences.
  - `AnnotationCanvas` (`src/components/PDFViewer/AnnotationCanvas/AnnotationCanvas.tsx`) draws ink + highlights above the PDF bitmap.
  - `comment-layer` draws clickable underlines for text comments.

### Zoom model (scale now, re-render later)
- Electron's built-in pinch-to-zoom is disabled via `setVisualZoomLevelLimits(1, 1)` in the main process
  so trackpad gestures pass through as `ctrl+wheel` events to `useZoomGesture` (`src/hooks/useZoomGesture.ts`).
- During a trackpad gesture:
  - `PDFViewer` captures a composite snapshot of the visible PDF canvases (including the padded capture region) and annotation canvases and shows it in
    `.zoom-snapshot-overlay` (a single overlay `<canvas>`).
  - The `.zoom-layer` is CSS-transformed via variables (`--zoom-ox/--zoom-oy/--zoom-scale`) so page chrome (background + shadow)
    scales in sync with the snapshot.
  - While the snapshot is active, the **entire** `.zoom-layer` is hidden (`visibility: hidden`) so no intermediate layout states
    (page shadows, centering shifts) are visible behind the snapshot bitmap.
- **Input tracking (v1.3.4+)**: All easing and dampening removed for 1:1 input-to-visual response (macOS Preview parity).
  - `WHEEL_EASING = 1.0` and `GESTURE_EASING = 1.0` — visual scale tracks input immediately, no asymptotic lag.
  - `GESTURE_SCALE_DAMPING = 1.0` — native gesture scale passed through unmodified.
  - `WHEEL_DEADZONE = 0` — even tiny trackpad deltas produce immediate visual feedback.
  - `SCALE_COMMIT_PRECISION = 10000` (0.0001 steps) — eliminates micro-jumps on commit.
- **Tile quality during zoom (v1.3.4+)**: `INTERACTION_TILE_SCALE_RATIO = 1.0` — tiles render at full quality
  during interaction, eliminating the flash that occurred when quality jumped from 82% to 100% on commit.
  This is safe because CSS transform handles visual zoom; tiles only re-render on commit, not mid-gesture.
- On commit (after debounce):
  - The new scroll position is computed to keep the zoom origin stable.
  - `pdfScale` is updated, the CSS transform is reset back to `1`, and the snapshot is released once the visible pages report
    readiness (or after a bounded timeout).
- Snapshot capture also paints a canvas shadow effect behind each page to replicate the CSS `box-shadow`
  that would otherwise disappear when the zoom-layer is hidden.
- Button zoom (toolbar +/- buttons, keyboard shortcuts):
  - Only the snapshot canvas is CSS-animated (the zoom-layer is NOT transformed). This avoids the "slide left then snap back"
    glitch that previously occurred when the zoom-layer transform was reset while layout hadn't settled.
  - The new `pdfScale` is committed after 16ms, but the snapshot release is debounced at 200ms after the last click.
    This keeps a single snapshot visible across rapid click sequences, eliminating the flash between individual clicks.
  - The snapshot stays visible until tiles are rendered at the new scale, giving the user a Chrome-like still page during zoom.

### Optional tile renderer (in progress)
- The repo includes a tile rendering pipeline (`src/lib/tiles/*`, `src/components/PDFViewer/TiledPage.tsx`) and a coordinator that can
  preload adjacent zoom levels. The default path currently uses `PageWrapper` (see `USE_TILE_RENDERER` in
  `src/components/PDFViewer/VirtualizedList.tsx`).

### Diagnostics
- Zoom smoke test (doctor mode): `node scripts/pdfviewer-cli.cjs doctor --scenario zoom --pretty`
- Toolbar zoom smoke test (doctor mode): `node scripts/pdfviewer-cli.cjs doctor --scenario zoom-toolbar --pretty`

## DOCX Editing (ONLYOFFICE)

### Approach
- The renderer embeds ONLYOFFICE Document Server inside a sandboxed iframe (`public/onlyoffice-frame.html`) to
  get page-faithful Word layout while keeping the app UI in control.
- The Electron main process runs a small local HTTP gateway to:
  - Serve the target `.docx` bytes to the Document Server.
  - Receive ONLYOFFICE save callbacks and persist the updated file back to disk.

### Key files
- Main gateway + IPC: `electron/handlers/onlyoffice.ts`
- Renderer integration: `src/components/DocEditor/index.tsx`

### Session flow
1. Renderer calls `onlyoffice:createSession` with a local file path + Document Server URL.
2. Main process starts (or reuses) the gateway server and returns an ONLYOFFICE config containing:
   - `document.url` pointing to a **Document-Server-reachable** gateway URL like
     `http://<gateway>/onlyoffice/files/<sessionId>`
   - `editorConfig.callbackUrl` pointing to a **Document-Server-reachable** gateway URL like
     `http://<gateway>/onlyoffice/callback/<sessionId>`
3. The iframe loads ONLYOFFICE `api.js` from the Document Server and creates a `DocsAPI.DocEditor`.
   - The renderer loads Document Server assets through the local gateway proxy (`/onlyoffice/proxy/...`) so
     the Document Server URL can be container-only (e.g. `host.docker.internal`) without breaking the host UI.
4. On save (or ForceSave), Document Server POSTs the callback payload; the gateway downloads the updated
   document and overwrites the original file.

## Clipboard Pipeline
- Blocksuite registers clipboard adapters by MIME type with priorities.
- Default priority order is: Blocksuite snapshot > Notion > HTML > image > plain text.
- The Markdown override uses `text/plain` when it matches Markdown patterns, otherwise it defers to HTML if available.

## Key Files
- Notebook UI: `src/components/Notebook/Notebook.tsx`
- Notebook editor: `src/components/Notebook/NotebookEditor.tsx`
- Comment editor: `src/components/PDFViewer/CommentEditor.tsx`
- Notebook persistence: `electron/handlers/notebook.ts`
- Markdown clipboard override: `src/blocksuite/clipboard.ts`
