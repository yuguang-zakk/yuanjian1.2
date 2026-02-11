import { GfxViewportElement } from './gfx/viewport-element.js';
import { VElement, VLine, VText } from './inline/index.js';
import { EditorHost } from './view/index.js';

export function effects() {
  // editor host
  if (!customElements.get('editor-host')) {
    customElements.define('editor-host', EditorHost);
  }
  // gfx
  if (!customElements.get('gfx-viewport')) {
    customElements.define('gfx-viewport', GfxViewportElement);
  }
  // inline
  if (!customElements.get('v-element')) {
    customElements.define('v-element', VElement);
  }
  if (!customElements.get('v-line')) {
    customElements.define('v-line', VLine);
  }
  if (!customElements.get('v-text')) {
    customElements.define('v-text', VText);
  }
}
