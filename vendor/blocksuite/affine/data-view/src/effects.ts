import { coreEffects } from './core/effect.js';
import { propertyPresetsEffects } from './property-presets/effect.js';
import { viewPresetsEffects } from './view-presets/effect.js';
import { widgetPresetsEffects } from './widget-presets/effect.js';

let dataViewEffectsReady = false;

export function effects() {
  if (dataViewEffectsReady) return;
  dataViewEffectsReady = true;
  coreEffects();
  propertyPresetsEffects();
  viewPresetsEffects();
  widgetPresetsEffects();
}
