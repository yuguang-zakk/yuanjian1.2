import { DataViewPropertiesSettingView } from './common/properties.js';
import { Button } from './component/button/button.js';
import { Overflow } from './component/overflow/overflow.js';
import { MultiTagSelect, MultiTagView } from './component/tags/index.js';
import { DataViewRootUI } from './data-view.js';
import { RecordDetail } from './detail/detail.js';
import { RecordField } from './detail/field.js';
import { VariableRefView } from './expression/ref/ref-view.js';
import { BooleanGroupView } from './group-by/renderer/boolean-group.js';
import { NumberGroupView } from './group-by/renderer/number-group.js';
import { SelectGroupView } from './group-by/renderer/select-group.js';
import { StringGroupView } from './group-by/renderer/string-group.js';
import { GroupSetting } from './group-by/setting.js';
import { AffineLitIcon, UniAnyRender, UniLit } from './index.js';
import { AnyRender } from './utils/uni-component/render-template.js';

function defineIfMissing(name: string, ctor: CustomElementConstructor) {
  if (!customElements.get(name)) {
    customElements.define(name, ctor);
  }
}

export function coreEffects() {
  defineIfMissing('affine-data-view-renderer', DataViewRootUI);
  defineIfMissing('any-render', AnyRender);
  defineIfMissing(
    'data-view-properties-setting',
    DataViewPropertiesSettingView
  );
  defineIfMissing('affine-data-view-record-field', RecordField);
  defineIfMissing('data-view-component-button', Button);
  defineIfMissing('component-overflow', Overflow);
  defineIfMissing('data-view-group-title-select-view', SelectGroupView);
  defineIfMissing('data-view-group-title-string-view', StringGroupView);
  defineIfMissing('data-view-group-title-number-view', NumberGroupView);
  defineIfMissing('affine-lit-icon', AffineLitIcon);
  defineIfMissing('data-view-group-setting', GroupSetting);
  defineIfMissing('affine-multi-tag-select', MultiTagSelect);
  defineIfMissing('data-view-group-title-boolean-view', BooleanGroupView);
  defineIfMissing('affine-multi-tag-view', MultiTagView);
  defineIfMissing('uni-lit', UniLit);
  defineIfMissing('uni-any-render', UniAnyRender);
  defineIfMissing('variable-ref-view', VariableRefView);
  defineIfMissing('affine-data-view-record-detail', RecordDetail);
}
