# PDF Annotation Viewer

A high-performance PDF viewer with annotation capabilities built with Electron, React, and Vite. Designed to rival native macOS Preview in smoothness with 60 FPS scrolling and zero-lag zooming.

## Key Performance Metrics

| Metric | Target | Implementation |
|--------|--------|----------------|
| 100-page PDF open time | < 1 second | Virtualized rendering |
| Scroll FPS | 60 FPS | react-window virtualization |
| Zoom gesture FPS | 60 FPS | CSS-first transform |
| Annotation accuracy | 100% zoom-independent | Coordinate transformation |

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Electron Main Process                     │
│  ┌─────────────────┐  ┌──────────────────────────────────┐  │
│  │  File Dialog    │  │  IPC Handlers (open, save, etc.) │  │
│  └─────────────────┘  └──────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                   Electron Renderer Process                  │
│  ┌───────────────────────────────────────────────────────┐  │
│  │                    ZoomContainer                       │  │
│  │  transform: scale(var(--zoom-scale)) ← GPU-accelerated│  │
│  │  ┌─────────────────────────────────────────────────┐  │  │
│  │  │         VirtualizedList (react-window)          │  │  │
│  │  │  ┌───────────────────────────────────────────┐  │  │  │
│  │  │  │              TiledPage                     │  │  │  │
│  │  │  │  ┌─────────────────┐ ┌─────────────────┐  │  │  │  │
│  │  │  │  │   TileGrid      │ │ Annotation      │  │  │  │  │
│  │  │  │  │   (tile cache)  │ │ Canvas (Layer)  │  │  │  │  │
│  │  │  │  └─────────────────┘ └─────────────────┘  │  │  │  │
│  │  │  └───────────────────────────────────────────┘  │  │  │
│  │  └─────────────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

## Debug CLI (Pipe)

The repo includes a lightweight debug CLI built on a single command registry ("pipe"). New features can
expose their diagnostic data by registering a handler in the pipe, and the CLI automatically gains access.

Examples:

```bash
yarn cli pipe list
yarn cli stats --pretty
yarn cli pipe run notebook:list --root ./localfolder
yarn cli doctor --scenario zoom --timeout 90000 --pretty
yarn cli doctor --scenario zoom-toolbar --timeout 90000 --pretty
```

Notes:
- `doctor --scenario zoom` now scrolls into deeper pages before gesture simulation and validates viewport stability (no large page jump) after commit.

## Notebook Editor (AFFiNE Theming)

The notebook view renders the AFFiNE editor container directly (no custom sidebar/title bar) and relies on
AFFiNE's theme CSS variables for styling. To keep the editor looking like AFFiNE:

- Theme variables: `@toeverything/theme/style.css` is imported in `src/main.tsx`.
- Fonts: `@toeverything/theme/fonts.css` is imported in `src/main.tsx` so the editor uses the same font stack.
- Light theme: the notebook view sets `document.documentElement.dataset.theme = 'light'` while mounted and
  restores the previous value on unmount. This keeps BlockSuite's ThemeService in light mode.
- BlockSuite workspace sources use TypeScript auto-accessors; the renderer build targets `es2020`
  in `electron.vite.config.ts` to downlevel these for Electron.

If the editor looks unstyled, verify these imports exist and that the notebook view is mounted.

Markdown paste handling:
- The editor prefers Markdown parsing for `text/plain` when the paste content looks like Markdown (tables, lists, headings, code fences). This keeps GFM tables and structured text intact when pasting from sources that provide both HTML and plain text.
- Slash menu and block actions use the Blocksuite widget with grouped items, fuzzy search, and drag handles for block reordering once content is split into blocks.
- Callout blocks are enabled in the embedded Blocksuite editor and available from the slash menu.

## Workspace Split Panel

The left ribbon includes a workspace toggle (panel icon). When enabled, the content area splits and a
rounded "workspace station" panel appears on the right. The divider between the main view and the panel
can be dragged to resize the workspace width. Files can also be split to the workspace via the file list
context menu, allowing PDFs, notebooks, or drawings to stay visible while working in the main tab.

## DOCX Editor (ONLYOFFICE)

The app can open and edit `.docx` files with page-faithful layout by embedding an **ONLYOFFICE Document Server**
instance. The Electron app hosts a small local HTTP gateway so the Document Server can fetch the file and
post save callbacks.

### Quick start (local Document Server)

1. Start ONLYOFFICE Document Server (example via Docker):

   ```bash
   docker run --rm -p 8080:80 onlyoffice/documentserver
   ```

2. In the app: click **DOC**. In the empty state, set **OnlyOffice Doc Server** to `http://localhost:8080`
   (or `http://localhost` if your container is published on port 80).
3. If Document Server is running in Docker, set **Gateway URL (for Doc Server)** to
   `http://host.docker.internal:23500` so the container can reach the host gateway (it may not resolve
   on the host OS).
4. Import a `.docx` (folder icon) or open one from the file tree.
5. Use `Cmd+S` / `Ctrl+S` to force-save back to disk.

### Environment variables

- `PDFVIEWER_ONLYOFFICE_GATEWAY_PORT`: gateway listen port (default `23500`).
- `PDFVIEWER_ONLYOFFICE_GATEWAY_HOST`: gateway bind host (default `0.0.0.0`).
- `PDFVIEWER_ONLYOFFICE_GATEWAY_EXTERNAL_BASE_URL`: default gateway URL to use in sessions (for the
  Document Server).
- `PDFVIEWER_ONLYOFFICE_ALLOW_EXTERNAL_FILES=1`: allow opening files outside `localfolder/` (not recommended).

## Draw Storage

Excalidraw files are stored as `.excalidraw` JSON files under `localfolder/` alongside notebook `.json`
entries. The renderer refreshes the local folder tree when drawings are created or saved so new items
appear immediately in the file list.

## Bookmarks

Right-click files in the local folder list to create bookmarks. Bookmarks are lightweight pointer files
stored under `localfolder/Bookmarks/` as `.bookmark.json` entries, so the original file is not duplicated.
Opening a bookmark resolves the target path and loads the underlying PDF, notebook, or drawing.

## PDF Comment Storage

PDF text comments are stored as sidecar JSON files under `localfolder/.pdfcomment/`, one per PDF.
Each file is named using the PDF basename with a `.comments.json` suffix to keep comment data
separate from notebook notes.

## PDF Annotation Storage

PDF annotations (pen strokes and text highlights) are stored as sidecar JSON files under
`localfolder/.pdfannotation/`, one per PDF. Each file contains:
- `annotations`: Map of page numbers to stroke annotations (pen, highlighter tool marks)
- `highlights`: Map of page numbers to text highlight rectangles

Annotations are auto-saved with 1-second debounce and loaded automatically when reopening a PDF.
The undo stack (50 levels) works across both strokes and highlights.

## Core Performance Patterns

### 1. Virtualized Scrolling (react-window)

**Problem**: Rendering 100+ PDF page canvases crashes the app.

**Solution**: Only render visible pages + 2 buffer pages.

```tsx
<FixedSizeList
  height={containerHeight}
  itemCount={numPages}
  itemSize={pageHeight * scale}
  overscanCount={2}  // Buffer pages
>
  {PageRow}
</FixedSizeList>
```

### 2. Zoom ("Scale + Commit")

**Problem**: Updating `pdfScale` forces `react-pdf` canvases to re-render; without buffering this produces flashes and “canvas conflicts”.

**Solution**:
- **During gesture**: keep `pdfScale` fixed and apply a GPU CSS transform on the `.zoom-layer` using CSS variables
  (`--zoom-ox/--zoom-oy/--zoom-scale`) for 60 FPS scaling.
- **Flash-free snapshot**: at zoom start, composite the visible page canvases (and annotation canvases) into a single overlay canvas
  and hide page canvases while the snapshot is active to prevent double-painting.
- **No transient overlap**: `PageWrapper` keeps `data-has-backup` in sync as soon as a backup bitmap exists so the `react-pdf` canvas
  doesn’t briefly show alongside the backup during fast zoom sequences.
- **After debounce**: commit the new `pdfScale` + anchored scroll position, reset the CSS transform back to `1`, then release the
  snapshot once visible pages are ready (or after a bounded timeout).

### 3. Glass Layer Sync

**Constraint**: Annotation canvas must be inside the same zoom container as PDF.

**Why**: When CSS-scaling the PDF, ink must scale visually with it instantly. If separate, annotations will drift.

```tsx
<div className="zoom-layer">
  <Page ... />
  <AnnotationCanvas ... />  {/* Same layer = synced scaling */}
</div>
```

### 4. Coordinate Transformation

**Problem**: Drawing while zoomed must save coordinates relative to original PDF size.

**Solution**: Transform screen coordinates to PDF coordinates:

```typescript
function screenToPDF(screenX, screenY, scale, cssScale) {
  const totalScale = scale * cssScale
  return {
    x: screenX / totalScale,
    y: screenY / totalScale
  }
}
```

### 5. Fit-to-Width on Load

**Problem**: PDF doesn't automatically fit the viewport width.

**Solution**: Calculate initial scale based on container width and PDF page width:

```typescript
const fitToWidthScale = useMemo(() => {
  const padding = 40 // 20px each side
  return Math.min(
    Math.max((containerWidth - padding) / pageWidth, MIN_SCALE),
    MAX_SCALE
  )
}, [containerWidth, pageWidth])
```

### 6. Zoom Scroll Compensation with Flexbox-Aware Centering

**Problem**: Zooming causes content to drift/jump away from viewport center. Traditional scroll-based calculations (`scrollTop + height/2`) fail when:
- Content is smaller than viewport (flexbox centering creates a gap)
- Sub-pixel rendering applies fractional offsets
- CSS transforms shift the content layer position

**Solution**: Use `getBoundingClientRect()` to get live DOM measurements that automatically account for flexbox centering, transforms, and actual visual positions:

```typescript
const handleSmoothZoom = (direction: 1 | -1) => {
  const outer = outerRef.current
  const transformEl = transformRef.current

  // Get LIVE metrics - handles flexbox centering automatically
  const outerRect = outer.getBoundingClientRect()
  const transformRect = transformEl.getBoundingClientRect()

  // Calculate viewport center in screen coordinates
  const viewportCenterY = outerRect.top + (outerRect.height / 2)
  const viewportCenterX = outerRect.left + (outerRect.width / 2)

  // Map screen coords to transform element's local space
  const originY = viewportCenterY - transformRect.top
  const originX = viewportCenterX - transformRect.left

  // Store in native (scale-1) coordinates for consistent math
  zoomCenterRef.current = {
    x: originX / pdfScale,
    y: originY / pdfScale
  }

  // Set transform-origin at actual visual center
  transformEl.style.transformOrigin = `${originX}px ${originY}px`

  // After render: restore scroll using native coordinates
  const newScrollTop = (locked.y * nextTotal) - (height / 2)
}
```

**Key Benefits**:
- `getBoundingClientRect()` measures actual rendered position including flexbox gaps
- Native (scale-1) coordinates ensure consistent reference across scale changes
- Transform-origin at visual center makes CSS zoom pivot around what user sees

### 7. Tile-Based Rendering (Experimental)

**Problem**: react-pdf re-renders entire pages on zoom (~100-200ms), causing visible flash even with backup canvas approach.

**Solution**: Render PDF pages as grids of 512x512 tiles cached at multiple zoom levels, enabling instant zoom transitions:

```
PageWrapper (default)
  ├── react-pdf canvas
  ├── TextLayer (react-pdf)
  └── AnnotationCanvas

TiledPage (experimental)
  ├── PreviewCanvas (low-res full page fallback)
  ├── TileGrid (positioned tile canvases)
  ├── TextLayer (react-pdf - unchanged)
  └── AnnotationCanvas (unchanged)

TileCache (singleton) - Multi-scale LRU cache, 200MB budget
PagePreviewCache - Low-res full-page bitmaps for zoom-out fallback
TileCoordinator - Priority queue for render jobs
CanvasPool - Reusable off-screen canvases (64 max)
```

**Zoom Flow (Tiles Path)**:
1. Gesture starts → Current tiles stay visible
2. During gesture → CSS `scale()` applied (instant, GPU)
3. Debounce expires → Commit scale; if tiles not ready, show preview fallback
4. Tiles stream in → Progressive sharpen
5. Tiles complete → Preview fades out

**Architecture**:
```typescript
// Tile system files (src/lib/tiles/)
types.ts           // TileKey, TileBitmap, Priority types
TileCache.ts       // LRU cache with 200MB budget (~50 tiles)
PagePreviewCache.ts// Low-res full-page fallback bitmaps
CanvasPool.ts      // Reusable canvas pool (64 canvases)
TileRenderer.ts    // Direct pdf.js tile rendering
TileCoordinator.ts // Priority queue, preload orchestration

// Configuration (src/utils/constants.ts)
TILE_SIZE = 512                // GPU-friendly tile size
TILE_CACHE_BUDGET = 100-200MB  // Adaptive based on device memory
MAX_CONCURRENT_RENDERS = 2-8   // Adaptive based on CPU cores
```

**Memory Budget**:
- Tile size: 512x512 logical → 1024x1024 physical (2x DPR)
- Per tile: ~4MB (RGBA)
- Budget: 100-200MB (adaptive based on device memory)
- Typical page: 6 tiles (2x3 grid)
- Capacity: ~4-8 pages or ~2-3 zoom levels of visible content

**Key Benefits**:
- **No flash (goal)**: Cached tiles or preview fallback display instantly during zoom
- **Progressive loading**: Tiles render incrementally for smooth experience
- **Memory efficient**: LRU eviction keeps memory bounded (Map-order O(1) recency updates/eviction)
- **Preloading**: Adjacent zoom levels pre-rendered in zoom direction
- **Smoother scale handoff**: fallback-scale tiles fade out only where exact-scale tiles are ready

**Text Layer Deferral**: During zoom gestures, text layer is hidden (visibility: hidden) to prevent flickering. Uses visibility instead of opacity for simpler behavior without transition timing issues.

**Current default**: The app uses the tiled renderer path in `src/components/PDFViewer/VirtualizedList.tsx` (`USE_TILE_RENDERER = true`).

```css
/* Hide text layer during zoom - instant, no transition */
.page-container[data-zooming="true"] .react-pdf__Page__textContent {
  visibility: hidden;
  pointer-events: none;
}

.page-container[data-zooming="false"] .react-pdf__Page__textContent {
  visibility: visible;
}
```

### 8. Snapshot-Based Button Zoom

**Problem**: Button zoom (toolbar +/- buttons) causes three issues:
1. White space appears when zooming out (snapshot only captures viewport)
2. Flash/flicker with ~1 second recovery (CSS animation completes but tiles need to re-render)
3. Rapid clicks cause snapshot to slide left/right (each click recalculates zoom center)

**Solution**: Capture visible pages with padding to a snapshot canvas, display during zoom animation, then release:

```typescript
// Capture snapshot with 35% padding on each side
const captureZoomSnapshot = () => {
  const padding = 0.35
  const paddedWidth = viewportWidth * (1 + padding * 2)
  const paddedHeight = viewportHeight * (1 + padding * 2)

  // Composite all visible page canvases
  for (const pageCanvas of visiblePages) {
    ctx.drawImage(pageCanvas, drawX + paddingOffset, drawY + paddingOffset)
  }

  // Position canvas with negative offset
  snapshotCanvas.style.left = `${-paddingOffsetX}px`
  snapshotCanvas.style.top = `${-paddingOffsetY}px`
}

// Lock zoom center on first click of rapid sequence
const isFirstClick = !zoomLockActiveRef.current
if (isFirstClick) {
  zoomLockActiveRef.current = true
  zoomCenterRef.current = calculateCenter()  // Only calculate ONCE
  captureZoomSnapshot()
  showZoomSnapshot()
}

// Scale snapshot during animation
snapshotCanvas.style.transform = `scale(${ratio})`

// Release after commit
releaseZoomSnapshot()
zoomLockActiveRef.current = false
```

**Key Features**:
- **35% padding**: Captures content beyond viewport to prevent white edges when zooming out
- **Zoom lock**: First click locks the zoom center, subsequent rapid clicks use same center
- **Snapshot overlay**: Hides content layer during animation, shows cached snapshot
- **Graceful release**: Releases snapshot only after visible pages reach expected scale and readiness, with viewport tile coverage checks before fallback release (bounded timeout)

### 9. Cursor-Anchored Gesture Zoom (Trackpad)

**Problem**: Trackpad pinch-to-zoom needs to feel natural while preserving the cursor anchor and avoiding white flashes.

**Solution**: Apply CSS transform during the gesture (blur zoom), then commit `pdfScale` and restore scroll so the anchor stays under the cursor.

```typescript
// On wheel/pinch: zoom blur layer around cursor
const originX = clientX - transformRect.left
const originY = clientY - transformRect.top
transformEl.style.transformOrigin = `${originX}px ${originY}px`
transformEl.style.setProperty('--zoom-scale', String(nextVisual / pdfScale))

// On debounce commit: keep anchor under cursor
const newScrollLeft = anchor.x * nextScale - cursorX
const newScrollTop = anchor.y * nextScale - cursorY
onCommitScroll?.(newScrollLeft, newScrollTop)
setScale(nextScale)
```

**Why it works**: Users see immediate, smooth blur zoom under their fingers, then the sharp render snaps in without the anchor drifting. Existing fallback tiles are CSS-scaled during handoff; tile canvases are only re-rasterized when a new bitmap arrives, avoiding blank frames from per-frame canvas buffer clears.

## Project Structure

```
pdfviewer/
├── electron/                    # Electron main process
│   ├── main.ts                  # App window creation, handler registration (~70 LOC)
│   ├── preload.ts               # Context bridge exposing file API to renderer
│   ├── types.ts                 # Shared type definitions (NotebookFile, DrawFile, etc.)
│   │
│   ├── lib/                     # Shared utilities
│   │   ├── index.ts             # Barrel exports
│   │   ├── atomicWrite.ts       # Atomic JSON file writing (temp + rename)
│   │   ├── sanitize.ts          # Title sanitization for filenames
│   │   └── paths.ts             # Path constants (NOTEBOOK_ROOT, etc.)
│   │
│   └── handlers/                # Modular IPC handlers
│       ├── index.ts             # Barrel exports
│       ├── filesystem.ts        # File dialogs, read/write, local folder operations
│       ├── pdfStorage.ts        # PDF comments and annotations handlers
│       ├── notebook.ts          # Notebook CRUD with write locks
│       └── drawing.ts           # Excalidraw drawing CRUD
│
├── src/
│   ├── main.tsx                 # React entry point, renders App
│   ├── App.tsx                  # Root component, renders LandingPage shell
│   ├── App.css                  # Global styles
│   ├── vite-env.d.ts            # Vite type declarations
│   │
│   ├── components/
│   │   ├── ErrorBoundary.tsx    # React error boundary for graceful error handling
│   │   │
│   │   ├── LandingPage/         # Tabbed shell for landing + embedded views
│   │   │   ├── index.ts         # Barrel export
│   │   │   ├── LandingPage.tsx  # Main orchestrator (~300 LOC)
│   │   │   ├── LandingPage.css  # Obsidian-inspired dark theme styles
│   │   │   ├── hooks/           # Extracted state management
│   │   │   │   ├── index.ts     # Barrel exports
│   │   │   │   ├── useTabManager.ts    # Tab CRUD + active tab state
│   │   │   │   ├── useFileTree.ts      # File tree loading + expansion
│   │   │   │   └── useWorkspacePanel.ts # Workspace panel resize logic
│   │   │   └── components/      # Extracted UI components
│   │   │       ├── index.ts     # Barrel exports
│   │   │       ├── TabBar.tsx   # Tab strip with new/close buttons
│   │   │       ├── UtilityRibbon.tsx   # Left icon bar
│   │   │       ├── FileTreeSidebar.tsx # Collapsible file tree
│   │   │       ├── WorkspacePanel.tsx  # Right split panel
│   │   │       └── WelcomeView.tsx     # Landing page cards
│   │   │
│   │   ├── Notebook/            # Notebook feature with BlockSuite editor
│   │   │   ├── Notebook.tsx     # Sidebar with note list and search
│   │   │   ├── NotebookEditor.tsx # BlockSuite-powered rich text editor
│   │   │   ├── constants.ts     # Configuration constants (auto-save delay, etc.)
│   │   │   └── Notebook.css     # Notebook UI styles
│   │   │
│   │   ├── PDFViewer/           # Main viewer orchestrator
│   │   │   ├── index.tsx        # Core component: coordinates all state, zoom, annotations
│   │   │   │                    #   → Uses: VirtualizedList, ZoomContainer, HoverToolbar,
│   │   │   │                    #           PageNumberPill, SelectionToolbar
│   │   │   │                    #   → Uses hooks: usePDFDocument, useZoomGesture, useAnnotations,
│   │   │   │                    #                 useHighlights, useSelectionPosition
│   │   │   │                    #   → Initializes TileCoordinator with getPageProxy
│   │   │   ├── VirtualizedList.tsx  # react-window VariableSizeList wrapper
│   │   │   │                    #   → Renders only visible pages + overscan buffer
│   │   │   │                    #   → Uses: TiledPage for each row
│   │   │   ├── TiledPage.tsx    # Tile-based page renderer (replaces PageWrapper)
│   │   │   │                    #   → Uses: TileGrid, react-pdf Page (text layer only), AnnotationCanvas
│   │   │   │                    #   → Uses: useTileManager for tile coordination
│   │   │   ├── TileGrid.tsx     # Renders positioned tile canvases
│   │   │   │                    #   → Displays TileBitmap array as positioned canvases
│   │   │   ├── PageWrapper.tsx  # Legacy page renderer (kept for reference)
│   │   │   │                    #   → Uses: react-pdf Page, AnnotationCanvas
│   │   │   │                    #   → Uses: useTextSelection for highlight capture
│   │   │   ├── ZoomContainer.tsx    # CSS transform wrapper for GPU-accelerated zoom
│   │   │   └── PDFViewer.css    # Viewer styles (includes tile-mode CSS)
│   │   │
│   │   ├── AnnotationCanvas/    # Drawing/highlight overlay per page
│   │   │   ├── index.tsx        # Canvas component handling pointer events
│   │   │   │                    #   → Uses: DrawingEngine for rendering
│   │   │   ├── DrawingEngine.ts # Canvas 2D rendering: strokes, highlights, eraser
│   │   │   └── AnnotationCanvas.css
│   │   │
│   │   ├── HoverToolbar/        # Top floating toolbar (shown on hover)
│   │   │   ├── HoverToolbar.tsx # File open, tool select, zoom controls
│   │   │   └── HoverToolbar.css
│   │   │
│   │   ├── SelectionToolbar/    # Floating toolbar on text selection
│   │   │   ├── index.ts         # Barrel export
│   │   │   ├── SelectionToolbar.tsx  # Explain, Ask AI, Comment, Copy, Highlight buttons
│   │   │   └── SelectionToolbar.css
│   │   │
│   │   └── PageNumberPill/      # "Page X of Y" indicator
│   │       ├── PageNumberPill.tsx
│   │       └── PageNumberPill.css
│   │
│   ├── lib/
│   │   └── tiles/               # Tile-based PDF rendering system
│   │       ├── index.ts         # Barrel exports
│   │       ├── types.ts         # TileKey, TileBitmap, Priority types
│   │       ├── TileCache.ts     # LRU cache with O(1) eviction, adaptive memory budget
│   │       ├── CanvasPool.ts    # Reusable off-screen canvas pool (32 max)
│   │       ├── TileRenderer.ts  # Direct pdf.js tile rendering
│   │       └── TileCoordinator.ts # Priority queue, preload orchestration
│   │
│   ├── hooks/
│   │   ├── index.ts             # Barrel exports for all hooks
│   │   ├── usePDFDocument.ts    # PDF loading via pdfjs-dist
│   │   │                        #   → Returns: pdfDocument, numPages, pageDimensions, pageRegistry, getPageProxy
│   │   ├── useZoomGesture.ts    # Pinch/scroll/button zoom with CSS-first strategy
│   │   │                        #   → Returns: pdfScale, cssScale, isZooming, zoomIn/Out
│   │   ├── useAnnotations.ts    # Stroke/annotation state with undo stack
│   │   │                        #   → Returns: annotations, activeStroke, tool, startStroke, etc.
│   │   ├── useTextSelection.ts  # Monitors native text selection for highlight capture
│   │   │                        #   → Calls onAddHighlight when selection in highlighter mode
│   │   ├── useTileManager.ts    # Manages tiles for a single page
│   │   │                        #   → Returns: tiles, isComplete, expectedTileCount
│   │   └── useSelectionPosition.ts  # Calculates toolbar position above selection
│   │                            #   → Returns: toolbarPosition, selectedText, clearSelection
│   │
│   ├── utils/
│   │   ├── index.ts             # Barrel exports
│   │   ├── constants.ts         # Config: zoom limits, presets, page gaps, drawing defaults
│   │   │                        #   → Exports: MIN_SCALE, MAX_SCALE, ZOOM_PRESETS, etc.
│   │   └── coordinateTransform.ts   # Math for screen ↔ PDF coordinate conversion
│   │                            #   → Exports: screenToPDF, pdfToScreen, getHighlightRectsFromSelection
│   │
│   └── types/
│       └── index.ts             # TypeScript definitions
│                                #   → Point, Stroke, Annotation, Tool, ViewerState, PageDimensions
│                                #   → Window.api type for Electron IPC
│
├── package.json                 # Dependencies and scripts
├── electron.vite.config.ts      # Electron-vite build configuration
├── tsconfig.json                # TypeScript config (references web + node configs)
├── tsconfig.web.json            # TS config for renderer (src/)
├── tsconfig.node.json           # TS config for main process (electron/)
└── .gitignore                   # Ignores node_modules, out/, compiled .js/.d.ts in src/
```

### Component Dependency Graph

```
App
 └── LandingPage (tabbed shell)
      ├── Tabs (add/close/select)
      ├── Sidebars (utility ribbon + file tree)
      └── Active View
           ├── Landing content (feature cards)
           ├── PDFViewer (main orchestrator)
           │    ├── HoverToolbar ─────────────── Tool selection, zoom controls
           │    ├── PageNumberPill ───────────── Current page indicator
           │    ├── SelectionToolbar ─────────── Context menu on text select
           │    │
           │    └── ZoomContainer ────────────── CSS transform for GPU zoom
           │         └── VirtualizedList ─────── react-window for 60fps scroll
           │              └── TiledPage ────────── Per-page container (tile-based)
           │                   ├── TileGrid ────────── Positioned tile canvases
           │                   │    └── TileCache ──── LRU cache (200MB budget)
           │                   │         └── TileCoordinator ── Priority queue
           │                   │              └── TileRenderer ── Direct pdf.js rendering
           │                   ├── Page (react-pdf) ── Text layer only
           │                   └── AnnotationCanvas ── Drawing/highlights overlay
           │                        └── DrawingEngine ── Canvas 2D operations
           └── Notebook (BlockSuite editor)
```

### Data Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│                         PDFViewer (State Hub)                        │
├─────────────────────────────────────────────────────────────────────┤
│  Hooks:                                                             │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────┐ │
│  │ usePDFDocument  │  │ useZoomGesture  │  │ useAnnotations      │ │
│  │ • pdfDocument   │  │ • pdfScale      │  │ • annotations       │ │
│  │ • pageRegistry  │  │ • cssScale      │  │ • activeStroke      │ │
│  │ • getPageProxy  │  │ • isZooming     │  │ • startStroke()     │ │
│  └────────┬────────┘  └────────┬────────┘  └──────────┬──────────┘ │
│           │                    │                      │             │
│  ┌────────┴────────┐  ┌────────┴────────┐  ┌─────────┴───────────┐ │
│  │ useHighlights   │  │useSelectionPos  │  │ useTextSelection    │ │
│  │ • highlights    │  │ • toolbarPos    │  │ (inside PageWrapper)│ │
│  │ • addHighlights │  │ • selectedText  │  │ • captures selection│ │
│  └─────────────────┘  └─────────────────┘  └─────────────────────┘ │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ Props flow down
                                ▼
┌─────────────────────────────────────────────────────────────────────┐
│  VirtualizedList → PageWrapper → AnnotationCanvas → DrawingEngine   │
│  (visible pages)   (page+canvas)  (pointer events)   (2D rendering) │
└─────────────────────────────────────────────────────────────────────┘
```

## Tech Stack

| Component | Library | Purpose |
|-----------|---------|---------|
| Framework | Electron | Desktop app shell |
| UI | React 18 | Component rendering |
| Build | Vite + electron-vite | Fast HMR development |
| PDF | react-pdf (pdfjs-dist) | PDF rendering |
| Virtualization | react-window | Efficient list rendering |
| Gestures | @use-gesture/react | Pinch/scroll handling |

## Commands

```bash
# Install dependencies
npm install

# Development with hot reload
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview

# Package for distribution
npm run build:mac    # macOS
npm run build:win    # Windows
npm run build:linux  # Linux
```

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl + O` | Open PDF file |
| `Cmd/Ctrl + Z` | Undo last annotation |
| `Cmd/Ctrl + 0` | Reset zoom to 100% |
| `Cmd/Ctrl + =` | Zoom in |
| `Cmd/Ctrl + -` | Zoom out |
| `V` | Select tool (default) |
| `P` | Pen tool (toggle) |
| `H` | Highlighter tool (toggle) |
| `E` | Eraser tool (toggle) |
| `Escape` | Clear text selection |

## Floating Selection Toolbar

When in select mode (default), selecting text on the PDF shows a floating toolbar with:

| Action | Description |
|--------|-------------|
| **Explain** | AI explanation (placeholder) |
| **Ask AI** | Ask AI about selection (placeholder) |
| **Comment** | Add comment (placeholder) |
| **Copy** | Copy text to clipboard |
| **Highlight** | Apply highlight to selection |

The toolbar is zoom-aware and uses `getBoundingClientRect()` to automatically position correctly regardless of zoom level or scroll position.

### Tool Toggle Behavior

Clicking an active tool in the toolbar deactivates it and returns to select mode. This provides a quick way to switch back to selection without needing a dedicated button.

## Configuration Constants

Located in `src/utils/constants.ts`:

```typescript
// Page dimensions (fallback values - actual dimensions read from PDF)
DEFAULT_PAGE_HEIGHT = 1100
DEFAULT_PAGE_WIDTH = 850

// Zoom limits
MIN_SCALE = 0.25
MAX_SCALE = 3.0
ZOOM_DEBOUNCE_MS = 50   // Commit quickly after gesture ends

// Virtualization
OVERSCAN_COUNT = 2  // Buffer pages above/below viewport

// Drawing
DEFAULT_PEN_WIDTH = 2
HIGHLIGHTER_OPACITY = 0.4
ERASER_RADIUS = 20

// Tile-based rendering
TILE_SIZE = 512              // Logical tile size (GPU-friendly)
TILE_CACHE_BUDGET            // Adaptive: 100-200MB based on device memory
MAX_CONCURRENT_RENDERS       // Adaptive: 2-8 based on CPU cores
```

**Note**: Page dimensions are automatically read from the loaded PDF document. The default values above are only used as fallbacks.

## Testing Checklist

- [ ] **Open 100-page PDF**: Opens in < 1 second
- [ ] **Fast scroll**: Drag scrollbar to page 50 without crash
- [ ] **Pinch zoom**: Smooth 60 FPS during gesture
- [ ] **Zoom smoothness (Preview.app quality)**:
  - [ ] No blank/white flash during zoom (tiles from cache)
  - [ ] Tiles render progressively (visible first)
  - [ ] No position shift between scales
  - [ ] Text layer doesn't flicker during zoom
  - [ ] Rapid zoom doesn't cause accumulated lag
- [ ] **Tile system**:
  - [ ] Memory stays under 200MB tile budget
  - [ ] Tiles preload in zoom direction
  - [ ] Canvas pool reuses canvases (no allocation spikes)
- [ ] **Ink stability**: Draw circle → zoom in/out → circle stays in place
- [ ] **Button zoom**: Click zoom in/out → No white flash between scales
- [ ] **Trackpad zoom**: Pinch on trackpad → View stays anchored, no page jump
- [ ] **Selection toolbar**: Select text → Floating toolbar appears above selection
- [ ] **Highlight from toolbar**: Select text → Click Highlight → Text is highlighted
- [ ] **Copy from toolbar**: Select text → Click Copy → Text copied to clipboard
- [ ] **Tool toggle**: Click Highlighter → active → Click again → Returns to select mode
- [ ] **Zoom-aware toolbar**: Select text → Zoom in/out → Toolbar stays correctly positioned

## Troubleshooting

### PDF appears too small / not filling viewport width

This issue occurs when the fit-to-width scale is calculated before the container has been properly measured. The fix ensures:

1. Container size is measured via ResizeObserver before applying fit-to-width
2. A `containerMeasured` flag tracks when actual dimensions are available
3. Fit-to-width logic only runs after container measurement completes

```typescript
// PDFViewer/index.tsx - Wait for proper container measurement
const [containerMeasured, setContainerMeasured] = useState(false)

// In ResizeObserver callback
setContainerMeasured(true)

// In fit-to-width effect - wait for measurement
if (pdfDocument && pageDimensions && containerMeasured && containerSize.width > 0) {
  setScale(fitToWidthScale)
}
```

### "Unable to preventDefault inside passive event listener"

This warning occurs when wheel event handlers conflict. The fix:
- Remove duplicate wheel listeners (ZoomContainer handles zoom via `@use-gesture/react`)
- Use `transform-origin: top left` for consistent zoom behavior


### TypeScript errors with `?url` imports

Ensure `src/vite-env.d.ts` exists with the type declaration:

```typescript
/// <reference types="vite/client" />

declare module '*?url' {
  const src: string
  export default src
}
```


### Ctrl+wheel zoom doesn't focus on cursor position

This occurs when the zoom math (in `useZoomGesture.ts`) calculates centering offsets that don't match the actual visual layout. The zoom logic assumes centered content, but react-window's inner container defaults to left-alignment.

**Solution**: Apply centering margins to the inner element when content is narrower than viewport:

```typescript
// VirtualizedList.tsx - Sync visual centering with zoom math
const createInnerElementType = (minWidth: number, containerWidth: number) => {
  const InnerElement = forwardRef(({ style, ...rest }, ref) => {
    const contentWidth = minWidth > 0 ? minWidth : (style?.width as number) || 0
    const shouldCenter = containerWidth > contentWidth && contentWidth > 0
    const centeringMargin = shouldCenter ? (containerWidth - contentWidth) / 2 : 0

    return (
      <div
        ref={ref}
        style={{
          ...style,
          minWidth: minWidth > 0 ? minWidth : undefined,
          marginLeft: centeringMargin > 0 ? centeringMargin : undefined,
          marginRight: centeringMargin > 0 ? centeringMargin : undefined,
        }}
        {...rest}
      />
    )
  })
  return InnerElement
}
```

This ensures the visual layout matches the zoom centering calculations, keeping the cursor anchor point stable during zoom gestures.


## Known Limitations

1. **Uniform page dimensions**: All pages assume the same dimensions as the first page (most PDFs have uniform page sizes)
2. **No PDF form support**: Annotation layer disabled
3. **Memory on very large PDFs**: Tile system uses 200MB budget with LRU eviction for large documents
4. **AI features**: Explain and Ask AI buttons are placeholders awaiting backend integration

## Notebook Feature

The application includes a notebook feature powered by BlockSuite, providing a rich text editing experience with the following capabilities:

### Features
- **Auto-save**: Changes are automatically saved every 400ms after edit
- **Search**: Filter notes by title with real-time search
- **Delete**: Remove notes with confirmation dialog
- **Error handling**: Graceful error recovery with retry functionality
- **Accessibility**: Keyboard navigation and ARIA labels for screen readers
- **Empty states**: Helpful messages when no notes exist or search returns no results

### Storage
- Notes are stored in `localfolder/docs/` directory
- Each note has two files: `{id}.json` (snapshot) and `{id}.yjs` (Y.js state)
- Index file at `localfolder/index.json` tracks all notes metadata

### Keyboard Shortcuts
| Shortcut | Action |
|----------|--------|
| `Delete` or `Backspace` | Delete focused note (with confirmation) |
| `Enter` or `Space` | Select note/folder in file tree |
| `Tab` | Navigate between UI elements |

## Recent Updates

### Version 1.3.4 - Preview-Quality Gesture Zoom

**Fixed**:
- ✅ Content drift during pinch zoom — Removed easing so visual scale tracks input 1:1 like macOS Preview
- ✅ Flash/flicker on zoom commit — Eliminated tile quality switch (INTERACTION_TILE_SCALE_RATIO 0.82→1.0) that caused all tiles to invalidate simultaneously when isZooming transitioned
- ✅ Initial zoom stickiness — Removed deadzone (was 1.2px) that swallowed small trackpad gestures
- ✅ Micro-jumps on scale commit — Increased precision from 0.01 to 0.0001 steps

**Root Cause**: Two issues combined: (1) WHEEL_EASING=0.62 caused the visual scale to perpetually lag behind finger input by ~38% per frame, creating visible drift; (2) INTERACTION_TILE_SCALE_RATIO=0.82 meant tiles rendered at 82% quality during zoom, then ALL tiles invalidated when isZooming→false, causing a flash before new full-quality tiles rendered.

**Changes** (`useZoomGesture.ts`):
- `WHEEL_EASING`: 0.62 → 1.0 (no easing, immediate response)
- `WHEEL_DEADZONE`: 1.2 → 0 (respond to all input)
- `GESTURE_SCALE_DAMPING`: 0.8 → 1.0 (1:1 gesture tracking)
- `GESTURE_EASING`: 0.72 → 1.0 (no easing for native gestures)
- `SCALE_COMMIT_PRECISION`: 100 → 10000 (0.0001 step)

**Changes** (`constants.ts`):
- `INTERACTION_TILE_SCALE_RATIO`: 0.82 → 1.0 (tiles always at full quality)

### Version 1.3.3 - Zoom Polish & Gesture Fix

**Fixed**:
- ✅ Gesture zoom (trackpad pinch) now works - Electron's built-in pinch-to-zoom was intercepting events; disabled via `setVisualZoomLevelLimits(1, 1)`
- ✅ Page shadows preserved during zoom - Snapshot canvas now paints canvas shadow effects to match CSS `box-shadow`
- ✅ Rapid toolbar zoom clicks are smooth - Separated scale commit (16ms) from snapshot release (200ms debounce) so clicks share one continuous snapshot

### Version 1.3.2 - Button Zoom Fix

**Fixed**:
- ✅ White space when zooming out - Snapshot now captures with 35% padding beyond viewport
- ✅ Flash/flicker during zoom - Snapshot overlay covers content during animation
- ✅ Rapid button clicks causing sliding - Zoom center locked on first click of sequence

**Implementation**:
- Added `snapshotCanvasRef` and `zoomLockActiveRef` refs for snapshot state management
- Added `captureZoomSnapshot()` - Composites visible page canvases with padding
- Added `showZoomSnapshot()` / `releaseZoomSnapshot()` - Toggle overlay visibility
- Modified `handleSmoothZoom()` to use snapshot system and lock zoom center

### Version 1.3.1 - Performance Optimizations

**Improvements**:
- ✅ Adaptive tile cache budget - 100-200MB based on device memory (via `navigator.deviceMemory`)
- ✅ Dynamic concurrent renders - 2-8 based on CPU cores (via `navigator.hardwareConcurrency`)
- ✅ O(1) LRU eviction - TileCache uses access order array instead of O(n) timestamp scan
- ✅ Cleanup - Removed unused files (backup files, screenshots, redundant lock file, unused hook)

### Version 1.3.0 - Tile-Based Rendering (Preview.app Quality)

**New Features**:
- ✅ Tile-based PDF rendering - Pages rendered as 512x512 tile grids for flash-free zoom
- ✅ Multi-scale tile cache - LRU cache with adaptive budget holds ~25-50 tiles
- ✅ Canvas pool - 32 reusable off-screen canvases to avoid allocation overhead
- ✅ Priority-based rendering - Visible tiles rendered first, preload in zoom direction
- ✅ Direct pdf.js rendering - Bypasses react-pdf for canvas, keeps text layer

**Architecture**:
- `src/lib/tiles/` - New tile system module
  - `TileCache.ts` - LRU cache with O(1) eviction, adaptive memory budget
  - `CanvasPool.ts` - Reusable canvas pool
  - `TileRenderer.ts` - Direct pdf.js tile rendering
  - `TileCoordinator.ts` - Priority queue and preload orchestration
- `TiledPage` component replaces `PageWrapper` for tile-based rendering
- `TileGrid` component positions and displays cached tiles
- `useTileManager` hook manages tiles for each page

**Benefits**:
- No flash during zoom - tiles from cache display instantly
- Memory bounded - LRU eviction keeps usage under budget
- Progressive loading - tiles render incrementally
- Preloading - adjacent zoom levels pre-rendered

### Version 1.2.0 - Architecture Improvements & Annotation Persistence

**New Features**:
- ✅ PDF annotation persistence - Strokes and highlights now saved automatically to `.pdfannotation/` sidecar files
- ✅ Annotations load automatically when reopening PDFs
- ✅ Debounced auto-save (1 second) to prevent excessive writes
- ✅ Combined `useAnnotations` hook now manages both strokes and highlights with unified undo stack

**Refactored**:
- ✅ LandingPage decomposition - Reduced from 817 LOC to ~300 LOC
- ✅ Extracted hooks: `useTabManager`, `useFileTree`, `useWorkspacePanel`
- ✅ Extracted components: `TabBar`, `UtilityRibbon`, `FileTreeSidebar`, `WorkspacePanel`, `WelcomeView`
- ✅ Better separation of concerns - Each hook/component has single responsibility
- ✅ IPC handler modularization - Reduced main.ts from 826 LOC to ~70 LOC
- ✅ Created `electron/handlers/` with domain-specific handler modules
- ✅ Created `electron/lib/` with shared utilities (atomic writes, sanitization, paths)
- ✅ Centralized type definitions in `electron/types.ts`

**Benefits**:
- No more lost annotations when closing PDFs
- Easier to test individual components
- Lower cognitive load when working on specific features
- Clearer data flow through explicit props
- Foundation for future state management improvements
- Main process code is now clean and focused on app lifecycle
- Each handler module can be maintained and tested independently
- Shared utilities reduce code duplication

### Version 1.1.0 - Blank App Fix & Notebook Enhancements

**Fixed**:
- ✅ Blank screen on app launch - Added API bridge availability checks
- ✅ React error crashes - Implemented error boundary for graceful error handling
- ✅ Missing loading states - Added loading UI during app initialization

**Enhanced**:
- ✅ Note deletion - Full delete functionality with confirmation
- ✅ Search functionality - Filter notes by title
- ✅ Error handling - Comprehensive error recovery in notebook
- ✅ Save status feedback - Visual feedback for save errors
- ✅ Accessibility - Keyboard navigation and ARIA labels
- ✅ Empty states - User-friendly messages for empty lists
- ✅ Code organization - Extracted constants for maintainability

## Draw Feature (Excalidraw Integration)

The application includes a visual drawing workspace powered by Excalidraw, providing infinite canvas capabilities for diagramming and visual thinking.

### Features
- **Infinite Canvas**: Unlimited drawing space with pan and zoom
- **Rich Drawing Tools**: Rectangles, circles, arrows, lines, text, and freehand drawing
- **Auto-save**: Changes are automatically saved every 2 seconds after edit
- **Collaboration Ready**: Built on Excalidraw library with Y.js support
- **File Persistence**: Drawings stored as `.excalidraw` files in `localfolder/`

### Storage
- Drawings are stored in `localfolder/*.excalidraw` files
- Each file contains complete Excalidraw scene data (elements, app state, files)
- File format uses JSON for easy inspection and version control

### Integration Architecture

**Library-Based Approach** (NOT a fork):
- Uses `@excalidraw/excalidraw` npm package as a library
- Thin wrapper component (`Draw.tsx`) handles only save/load logic
- All drawing features provided by Excalidraw library (no custom drawing engine)
- Excalidraw team maintains the drawing functionality
- Easy updates via `npm update`

**Why Library Approach**:
- ✅ **Simple**: Just install and use, no complex forking
- ✅ **Maintained**: Automatic bug fixes and features from Excalidraw team
- ✅ **Standard**: This is how Notion, Linear, and others integrate Excalidraw
- ✅ **Future-Ready**: Opens door for LLM integration (read/generate/modify drawings)

### LLM Integration Potential (Future Enhancement)

The library approach enables powerful AI features:
- **Read drawings**: LLM can parse Excalidraw JSON to understand diagrams
- **Generate elements**: LLM creates shapes, arrows, text programmatically
- **Modify layouts**: LLM reorganizes elements for better visual structure
- **Natural language**: "Create a flowchart showing X → Y → Z"
- **Smart suggestions**: "Add error handling boxes to this system diagram"

**Implementation Path**:
1. Phase 1 (Current): Basic save/load with Excalidraw library ✅
2. Phase 2: Add utility functions for programmatic element creation
3. Phase 3: Add IPC handler for LLM to modify drawings
4. Phase 4: UI for LLM drawing assistance

### Keyboard Shortcuts
| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl + Z` | Undo |
| `Cmd/Ctrl + Shift + Z` | Redo |
| `V` | Selection tool |
| `R` | Rectangle |
| `D` | Diamond |
| `O` | Ellipse |
| `A` | Arrow |
| `L` | Line |
| `T` | Text |
| `P` | Pen (freehand) |

## Chrome PDF Viewer Performance Roadmap

Concrete steps to approach Chrome's native PDF viewer performance:

### Tier 1: High Impact (do first)
- [ ] **OffscreenCanvas + Web Workers**: Move pdf.js tile rendering off the main thread using `OffscreenCanvas` in a worker pool. This unblocks the UI during heavy re-renders and is the single biggest perf win.
- [ ] **Progressive rendering**: Render tiles at low DPR (0.5x) first for instant feedback, then replace with full DPR (2x) tiles. Chrome does this — you see a slightly blurry page that sharpens.
- [ ] **Smarter tile prefetching**: Preload tiles for the next 2-3 pages in scroll direction and the next zoom preset in zoom direction. Cancel stale prefetch jobs when direction changes.

### Tier 2: Medium Impact
- [ ] **GPU compositing hints**: Use `will-change: transform` on tile canvases and page containers to keep them as GPU compositor layers. Avoid layout thrashing by reading layout properties in batches.
- [ ] **Reduce react-window re-renders**: The `VariableSizeList` resets all items on scale change. Investigate partial resets (only visible + overscan range) and stable `InnerElement` type references.
- [ ] **Bitmap transfer instead of drawImage**: Use `createImageBitmap()` + `transferToImageBitmap()` for zero-copy tile handoff from workers to main thread canvases.

### Tier 3: Polish
- [ ] **Scroll prediction**: Use scroll velocity to predict which pages will be visible in ~200ms and start rendering them early.
- [ ] **Canvas recycling pool**: Expand the existing `CanvasPool` to also recycle the DOM canvas elements used by `TileGrid`, avoiding DOM creation/destruction costs.
- [ ] **Incremental text layer**: Only mount text layer divs for visible pages after tiles are rendered. Currently text layers mount alongside pages.

## Future Enhancements

- [ ] Per-page dimension support (for PDFs with varying page sizes)
- [ ] Annotation persistence (save to file)
- [ ] AI integration (Explain, Ask AI features)
- [ ] Comment/note system with persistence
- [ ] Shape tools (rectangle, arrow, line)
- [ ] Multi-page annotation export
- [ ] Thumbnail sidebar with virtualization
- [ ] Notebook: Tag system for organization
- [ ] Notebook: Note linking and backlinks
- [ ] Notebook: Export to Markdown
- [ ] Draw: LLM-assisted diagram generation
- [ ] Draw: PDF annotation integration (draw on PDFs)
- [ ] Draw: Export to PNG/SVG
