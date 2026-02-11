import '@toeverything/theme/style.css'
import '@toeverything/theme/fonts.css'
import { effects as foundationEffects } from '@blocksuite/affine-foundation/effects'
import { SignalWatcher, WithDisposable } from '@blocksuite/affine/global/lit'
import { DocMode, DEFAULT_PAGE_BLOCK_HEIGHT, DEFAULT_PAGE_BLOCK_WIDTH } from '@blocksuite/affine/model'
import {
  DocModeExtension,
  EditorSettingExtension,
  FeatureFlagService,
  ParseDocUrlExtension,
  ThemeProvider
} from '@blocksuite/affine/shared/services'
import { createDefaultDoc } from '@blocksuite/affine/shared/utils'
import { ClipboardAdapterConfigExtension } from '@blocksuite/affine/std'
import { BlockStdScope, ShadowlessElement } from '@blocksuite/affine/std'
import type { ExtensionType, Store } from '@blocksuite/affine/store'
import { Text } from '@blocksuite/affine/store'
import { TestWorkspace } from '@blocksuite/affine/store/test'
import { MarkdownAdapter } from '@blocksuite/affine/shared/adapters'
import { effects as outlineEffects } from '@blocksuite/affine-fragment-outline/effects'
import {
  StoreExtensionManager,
  ViewExtensionManager
} from '@blocksuite/affine/ext-loader'
import { getInternalStoreExtensions } from '@blocksuite/affine/extensions/store'
import { getInternalViewExtensions } from '@blocksuite/affine/extensions/view'
import { computed, signal } from '@preact/signals-core'
import { css, html } from 'lit'
import { property } from 'lit/decorators.js'
import { keyed } from 'lit/directives/keyed.js'
import { when } from 'lit/directives/when.js'
import type { BlockModel } from '@blocksuite/affine/store'
import type { DocModeProvider } from '@blocksuite/affine/shared/services'
import type { Subscription } from 'rxjs'
import { Subject } from 'rxjs'
import * as Y from 'yjs'

const installSafeCustomElementsDefine = () => {
  if (typeof customElements === 'undefined') return
  const registry = customElements as CustomElementRegistry & {
    __safeDefineInstalled?: boolean
    __originalDefine?: CustomElementRegistry['define']
  }
  if (registry.__safeDefineInstalled) return
  const originalDefine = registry.define.bind(registry)
  registry.define = ((name, constructor, options) => {
    if (registry.get(name)) return
    originalDefine(name, constructor, options)
  }) as CustomElementRegistry['define']
  registry.__safeDefineInstalled = true
  registry.__originalDefine = originalDefine
}

installSafeCustomElementsDefine()

const MARKDOWN_TABLE_REGEX =
  /(^|\n)\s*\|?.+\|.+\n\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*($|\n)/
const MARKDOWN_SIGNAL_REGEXES = [
  /(^|\n)#{1,6}\s+\S+/, // headings
  /(^|\n)>\s+\S+/, // blockquote
  /(^|\n)```/, // fenced code
  /(^|\n)~~~/, // fenced code (alt)
  /(^|\n)([-*+]|\d+\.)\s+\S+/, // lists
  /(^|\n)- \[( |x|X)\]\s+\S+/, // task list
  /(^|\n)---\s*($|\n)/ // horizontal rule
]

const looksLikeMarkdown = (text: string) => {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (MARKDOWN_TABLE_REGEX.test(trimmed)) return true
  return MARKDOWN_SIGNAL_REGEXES.some(regex => regex.test(trimmed))
}

const snapshotHasContent = (block?: any): boolean => {
  if (!block || typeof block !== 'object') return false
  const flavour = typeof block.flavour === 'string' ? block.flavour : ''
  const emptyFlavours = new Set([
    'affine:page',
    'affine:surface',
    'affine:note',
    'affine:paragraph'
  ])
  if (flavour && !emptyFlavours.has(flavour)) return true
  const props = block.props as Record<string, any> | undefined
  const delta = props?.text?.delta
  if (Array.isArray(delta)) {
    for (const op of delta) {
      const insert = op && typeof op === 'object' ? op.insert : null
      if (typeof insert === 'string' && insert.trim().length > 0) {
        return true
      }
    }
  }
  const children = Array.isArray(block.children) ? block.children : []
  return children.some(child => snapshotHasContent(child))
}

class SmartMarkdownAdapter extends MarkdownAdapter {
  override async toSliceSnapshot(
    payload: Parameters<MarkdownAdapter['toSliceSnapshot']>[0]
  ) {
    const file = typeof payload.file === 'string' ? payload.file : ''
    if (!looksLikeMarkdown(file)) return null
    return super.toSliceSnapshot(payload)
  }
}

const SmartMarkdownClipboardExtension = ClipboardAdapterConfigExtension({
  mimeType: 'text/plain',
  adapter: SmartMarkdownAdapter,
  priority: 92
})

let cachedStoreExtensions: ExtensionType[] | null = null
let cachedViewManager: ViewExtensionManager | null = null
let cachedPageViewSpecs: ExtensionType[] | null = null
let cachedEdgelessViewSpecs: ExtensionType[] | null = null
let editorContainerRegistered = false
let foundationEffectsReady = false
let outlineEffectsReady = false

const ensureFoundationEffects = () => {
  if (foundationEffectsReady) return
  try {
    foundationEffects()
  } catch (error) {
    console.warn('Foundation effects already registered:', error)
  }
  foundationEffectsReady = true
}

export const ensureOutlinePanel = () => {
  if (outlineEffectsReady) return
  try {
    outlineEffects()
  } catch (error) {
    console.warn('Outline effects already registered:', error)
  }
  outlineEffectsReady = true
}

const editorSetting$ = signal({
  edgelessScrollZoom: false,
  edgelessDisableScheduleUpdate: false,
  docCanvasPreferView: 'affine:embed-synced-doc'
})

const primaryModeMap = new Map<string, DocMode>()
const primaryModeSlots = new Map<string, Subject<DocMode>>()

const createDocModeProvider = (
  editor: PdfviewerEditorContainer
): DocModeProvider => {
  return {
    setPrimaryMode(mode: DocMode, docId: string) {
      primaryModeMap.set(docId, mode)
      primaryModeSlots.get(docId)?.next(mode)
    },
    getPrimaryMode(docId: string) {
      return primaryModeMap.get(docId) ?? 'page'
    },
    togglePrimaryMode(docId: string) {
      const mode = primaryModeMap.get(docId) === 'page' ? 'edgeless' : 'page'
      primaryModeMap.set(docId, mode)
      primaryModeSlots.get(docId)?.next(mode)
      return mode
    },
    onPrimaryModeChange(handler: (mode: DocMode) => void, docId: string): Subscription {
      if (!primaryModeSlots.has(docId)) {
        primaryModeSlots.set(docId, new Subject())
      }
      return primaryModeSlots.get(docId)!.subscribe(handler)
    },
    setEditorMode(mode: DocMode) {
      editor.mode = mode
    },
    getEditorMode() {
      return editor.mode
    }
  }
}

export const getStoreExtensions = () => {
  if (!cachedStoreExtensions) {
    const manager = new StoreExtensionManager(getInternalStoreExtensions())
    cachedStoreExtensions = manager.get('store').concat(SmartMarkdownClipboardExtension)
  }
  return cachedStoreExtensions
}

export const getViewManager = () => {
  if (!cachedViewManager) {
    cachedViewManager = new ViewExtensionManager(getInternalViewExtensions())
  }
  return cachedViewManager
}

const getBaseViewSpecs = () => {
  if (!cachedPageViewSpecs || !cachedEdgelessViewSpecs) {
    const viewManager = getViewManager()
    if (!cachedPageViewSpecs) {
      cachedPageViewSpecs = viewManager.get('page')
    }
    if (!cachedEdgelessViewSpecs) {
      cachedEdgelessViewSpecs = viewManager.get('edgeless')
    }
  }
  return {
    page: cachedPageViewSpecs!,
    edgeless: cachedEdgelessViewSpecs!
  }
}

export class PdfviewerEditorContainer extends SignalWatcher(
  WithDisposable(ShadowlessElement)
) {
  static override styles = css`
    .affine-page-viewport {
      position: relative;
      display: flex;
      flex-direction: column;
      height: 100%;
      overflow-x: visible;
      overflow-y: auto;
      padding: 0 24px;
      container-name: viewport;
      container-type: inline-size;
      font-family: var(--affine-font-family);
    }
    .affine-page-viewport * {
      box-sizing: border-box;
    }

    .playground-page-editor-container {
      flex-grow: 1;
      font-family: var(--affine-font-family);
      display: block;
      height: 100%;
    }

    .playground-page-editor-container * {
      box-sizing: border-box;
    }

    .edgeless-editor-container {
      font-family: var(--affine-font-family);
      background: var(--affine-background-primary-color);
      display: block;
      height: 100%;
      position: relative;
      overflow: clip;
    }

    .edgeless-editor-container * {
      box-sizing: border-box;
    }

    .affine-edgeless-viewport {
      display: block;
      height: 100%;
      position: relative;
      overflow: clip;
      container-name: viewport;
      container-type: inline-size;
    }
  `

  private readonly _doc = signal<Store>()

  private readonly _edgelessSpecs = signal<ExtensionType[]>([])

  private readonly _mode = signal<DocMode>('page')

  private readonly _pageSpecs = signal<ExtensionType[]>([])

  private readonly _specs = computed(() =>
    this._mode.value === 'page'
      ? this._pageSpecs.value
      : this._edgelessSpecs.value
  )

  private readonly _std = computed(() => {
    return new BlockStdScope({
      store: this.doc,
      extensions: this._specs.value
    })
  })

  private readonly _editorTemplate = computed(() => {
    return this._std.value.render()
  })

  get doc() {
    return this._doc.value as Store
  }

  set doc(doc: Store) {
    this._doc.value = doc
  }

  set edgelessSpecs(specs: ExtensionType[]) {
    this._edgelessSpecs.value = specs
  }

  get edgelessSpecs() {
    return this._edgelessSpecs.value
  }

  get host() {
    try {
      return this.std.host
    } catch {
      return null
    }
  }

  get mode() {
    return this._mode.value
  }

  set mode(mode: DocMode) {
    this._mode.value = mode
  }

  set pageSpecs(specs: ExtensionType[]) {
    this._pageSpecs.value = specs
  }

  get pageSpecs() {
    return this._pageSpecs.value
  }

  get rootModel() {
    return this.doc.root as BlockModel
  }

  get std() {
    return this._std.value
  }

  override connectedCallback() {
    super.connectedCallback()

    this._disposables.add(
      this.doc.slots.rootAdded.subscribe(() => this.requestUpdate())
    )
  }

  override firstUpdated() {
    if (this.mode === 'page') {
      setTimeout(() => {
        if (this.autofocus && this.mode === 'page') {
          const richText = this.querySelector('rich-text')
          const inlineEditor = richText?.inlineEditor
          inlineEditor?.focusEnd()
        }
      })
    }
  }

  override render() {
    const mode = this._mode.value
    const themeService = this.std.get(ThemeProvider)
    const appTheme = themeService.app$.value
    const edgelessTheme = themeService.edgeless$.value

    return html`${keyed(
      this.rootModel.id + mode,
      html`
        <div
          data-theme=${mode === 'page' ? appTheme : edgelessTheme}
          class=${mode === 'page'
            ? 'affine-page-viewport'
            : 'affine-edgeless-viewport'}
        >
          ${when(
            mode === 'page',
            () => html` <doc-title .doc=${this.doc}></doc-title> `
          )}
          <div
            class=${mode === 'page'
              ? 'page-editor playground-page-editor-container'
              : 'edgeless-editor-container'}
          >
            ${this._editorTemplate.value}
          </div>
        </div>
      `
    )}`
  }

  switchEditor(mode: DocMode) {
    this._mode.value = mode
  }

  @property({ attribute: false })
  override accessor autofocus = false
}

declare global {
  interface HTMLElementTagNameMap {
    'affine-editor-container': PdfviewerEditorContainer
  }
}

export const ensureEditorContainer = () => {
  ensureFoundationEffects()
  if (editorContainerRegistered) return
  if (!customElements.get('affine-editor-container')) {
    customElements.define('affine-editor-container', PdfviewerEditorContainer)
  }
  editorContainerRegistered = true
}

const normalizeYjsUpdate = (update: unknown) => {
  if (!update) return null
  if (update instanceof Uint8Array) return update
  if (update instanceof ArrayBuffer) return new Uint8Array(update)
  if (ArrayBuffer.isView(update)) {
    return new Uint8Array(update.buffer)
  }
  return null
}

const ensureStoreRoot = (store: Store, title?: string) => {
  if (store.root) return
  const rootId = store.addBlock('affine:page', {
    title: new Text(title ?? '')
  })
  store.addBlock('affine:surface', {}, rootId)
  const noteId = store.addBlock(
    'affine:note',
    {
      xywh: `[0, 0, ${DEFAULT_PAGE_BLOCK_WIDTH}, ${DEFAULT_PAGE_BLOCK_HEIGHT}]`
    },
    rootId
  )
  store.addBlock('affine:paragraph', {}, noteId)
  store.resetHistory()
}

export const createWorkspace = () => {
  const workspace = new TestWorkspace()
  workspace.storeExtensions = getStoreExtensions()
  workspace.meta.initialize()
  workspace.start()
  return workspace
}

export const loadStoreFromSnapshot = async (options: {
  id: string
  title?: string
  snapshot?: any | null
  yjsUpdate?: unknown
}) => {
  const workspace = createWorkspace()

  if (options.snapshot?.blocks) {
    const doc = workspace.createDoc(options.id)
    doc.load()
    const store = doc.getStore({ id: options.id })
    const transformer = store.getTransformer()
    await transformer.snapshotToBlock(options.snapshot.blocks, store)
    ensureStoreRoot(store, options.title ?? '')

    if (options.snapshot.meta) {
      workspace.meta.setDocMeta(options.id, {
        title: options.snapshot.meta.title ?? options.title ?? '',
        createDate: options.snapshot.meta.createDate ?? Date.now(),
        tags: options.snapshot.meta.tags ?? []
      })
    }

    const update = normalizeYjsUpdate(options.yjsUpdate)
    if (update?.byteLength && !snapshotHasContent(options.snapshot.blocks)) {
      const ydoc = store.doc.spaceDoc
      if (ydoc) {
        Y.applyUpdate(ydoc, update)
      }
    }

    return { store, workspace }
  }

  const store = createDefaultDoc(workspace, {
    id: options.id,
    title: options.title ?? ''
  })
  const update = normalizeYjsUpdate(options.yjsUpdate)
  if (update?.byteLength) {
    const ydoc = store.doc.spaceDoc
    if (ydoc) {
      Y.applyUpdate(ydoc, update)
    }
  }
  return { store, workspace }
}

export const createEditorContainer = (store: Store) => {
  ensureEditorContainer()
  const editor = document.createElement('affine-editor-container') as PdfviewerEditorContainer
  const baseSpecs = getBaseViewSpecs()
  store.get(FeatureFlagService).setFlag('enable_advanced_block_visibility', true)
  const docModeExtension = DocModeExtension(createDocModeProvider(editor))
  const editorSettingExtension = EditorSettingExtension({ setting$: editorSetting$ })
  const parseDocUrlExtension = ParseDocUrlExtension({
    parseDocUrl: () => undefined
  })
  editor.autofocus = true
  editor.mode = 'page'
  editor.style.setProperty('--affine-paragraph-space', '4px')
  editor.style.setProperty('--affine-paragraph-margin', '2px 0')
  editor.style.setProperty('--affine-line-height', '1.5')
  editor.doc = store
  editor.pageSpecs = [
    ...baseSpecs.page,
    editorSettingExtension,
    parseDocUrlExtension,
    docModeExtension
  ]
  editor.edgelessSpecs = [
    ...baseSpecs.edgeless,
    editorSettingExtension,
    parseDocUrlExtension,
    docModeExtension
  ]
  return editor
}
