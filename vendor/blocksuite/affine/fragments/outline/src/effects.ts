import { AFFINE_OUTLINE_NOTICE, OutlineNotice } from './body/outline-notice';
import {
  AFFINE_OUTLINE_PANEL_BODY,
  OutlinePanelBody,
} from './body/outline-panel-body';
import { AFFINE_OUTLINE_NOTE_CARD, OutlineNoteCard } from './card/outline-card';
import {
  AFFINE_OUTLINE_BLOCK_PREVIEW,
  OutlineBlockPreview,
} from './card/outline-preview';
import {
  AFFINE_OUTLINE_PANEL_HEADER,
  OutlinePanelHeader,
} from './header/outline-panel-header';
import {
  AFFINE_OUTLINE_NOTE_PREVIEW_SETTING_MENU,
  OutlineNotePreviewSettingMenu,
} from './header/outline-setting-menu';
import {
  AFFINE_MOBILE_OUTLINE_MENU,
  MobileOutlineMenu,
} from './mobile-outline-panel';
import { AFFINE_OUTLINE_PANEL, OutlinePanel } from './outline-panel';
import { AFFINE_OUTLINE_VIEWER, OutlineViewer } from './outline-viewer';

let outlineEffectsReady = false;

function defineIfMissing(name: string, ctor: CustomElementConstructor) {
  if (!customElements.get(name)) {
    customElements.define(name, ctor);
  }
}

export function effects() {
  if (outlineEffectsReady) return;
  outlineEffectsReady = true;
  defineIfMissing(
    AFFINE_OUTLINE_NOTE_PREVIEW_SETTING_MENU,
    OutlineNotePreviewSettingMenu
  );
  defineIfMissing(AFFINE_OUTLINE_NOTICE, OutlineNotice);
  defineIfMissing(AFFINE_OUTLINE_PANEL, OutlinePanel);
  defineIfMissing(AFFINE_OUTLINE_PANEL_HEADER, OutlinePanelHeader);
  defineIfMissing(AFFINE_OUTLINE_NOTE_CARD, OutlineNoteCard);
  defineIfMissing(AFFINE_OUTLINE_VIEWER, OutlineViewer);
  defineIfMissing(AFFINE_MOBILE_OUTLINE_MENU, MobileOutlineMenu);
  defineIfMissing(AFFINE_OUTLINE_BLOCK_PREVIEW, OutlineBlockPreview);
  defineIfMissing(AFFINE_OUTLINE_PANEL_BODY, OutlinePanelBody);
}
