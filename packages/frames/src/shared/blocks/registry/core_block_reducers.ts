import { BLOCK_CONTEXT, BLOCK_FRAGMENT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Reducer } from '../runtime/reducer.ts';
import accordionReducer from '../nodes/blocks/accordion/accordion_reducer.ts';
import boxReducer from '../nodes/blocks/box/box_reducer.ts';
import buttonReducer from '../nodes/blocks/button/button_reducer.ts';
import caseReducer from '../nodes/blocks/case/case_reducer.ts';
import checkboxReducer from '../nodes/blocks/checkbox/checkbox_reducer.ts';
import columnReducer from '../nodes/blocks/column/column_reducer.ts';
import contextReducer from '../nodes/blocks/context/context_reducer.ts';
import cycleReducer from '../nodes/blocks/cycle/cycle_reducer.ts';
import facetReducer from '../nodes/blocks/facet/facet_reducer.ts';
import fieldFilterReducer from '../nodes/blocks/field_filter/field_filter_reducer.ts';
import filterContextReducer from '../nodes/blocks/filter_context/filter_context_reducer.ts';
import foreachReducer from '../nodes/blocks/foreach/foreach_reducer.ts';
import fragmentReducer from '../nodes/blocks/fragment/fragment_reducer.ts';
import gridReducer from '../nodes/blocks/grid/grid_reducer.ts';
import layersReducer from '../nodes/blocks/layers/layers_reducer.ts';
import lazyReducer from '../nodes/blocks/lazy/lazy_reducer.ts';
import linkReducer from '../nodes/blocks/link/link_reducer.ts';
import optionReducer from '../nodes/blocks/option/option_reducer.ts';
import pageReducer from '../nodes/blocks/page/page_reducer.ts';
import paginationReducer from '../nodes/blocks/pagination/pagination_reducer.ts';
import panelReducer from '../nodes/blocks/panel/panel_reducer.ts';
import progressReducer from '../nodes/blocks/progress/progress_reducer.ts';
import redirectReducer from '../nodes/blocks/redirect/redirect_reducer.ts';
import queryBarReducer from '../nodes/blocks/query_bar/query_bar_reducer.ts';
import rowReducer from '../nodes/blocks/row/row_reducer.ts';
import sidebarReducer from '../nodes/blocks/sidebar/sidebar_reducer.ts';
import stackReducer from '../nodes/blocks/stack/stack_reducer.ts';
import switchReducer from '../nodes/blocks/switch/switch_reducer.ts';
import stepsReducer from '../nodes/blocks/steps/steps_reducer.ts';
import tabsReducer from '../nodes/blocks/tabs/tabs_reducer.ts';
import textReducer from '../nodes/blocks/text/text_reducer.ts';
import tooltipReducer from '../nodes/blocks/tooltip/tooltip_reducer.ts';
import useReducer, { useLazyReducer } from '../nodes/blocks/use/use_reducer.ts';
import badgeReducer from '../nodes/blocks/badge/badge_reducer.ts';

export const coreBlockReducers = {
  [BLOCK_CONTEXT]: contextReducer,
  [BLOCK_FRAGMENT]: fragmentReducer,
  '@block/accordion': accordionReducer,
  '@block/box': boxReducer,
  '@block/button': buttonReducer,
  '@block/case': caseReducer,
  '@block/checkbox': checkboxReducer,
  '@block/column': columnReducer,
  '@block/cycle': cycleReducer,
  '@block/facet': facetReducer,
  '@block/field_filter': fieldFilterReducer,
  '@block/filter_context': filterContextReducer,
  '@block/foreach': foreachReducer,
  '@block/grid': gridReducer,
  '@block/layers': layersReducer,
  '@block/lazy': lazyReducer,
  '@block/link': linkReducer,
  '@block/option': optionReducer,
  '@block/page': pageReducer,
  '@block/pagination': paginationReducer,
  '@block/panel': panelReducer,
  '@block/progress': progressReducer,
  '@block/redirect': redirectReducer,
  '@block/query_bar': queryBarReducer,
  '@block/row': rowReducer,
  '@block/sidebar': sidebarReducer,
  '@block/stack': stackReducer,
  '@block/switch': switchReducer,
  '@block/steps': stepsReducer,
  '@block/tabs': tabsReducer,
  '@block/text': textReducer,
  '@block/tooltip': tooltipReducer,
  '@block/use': useReducer,
  '@block/use_lazy': useLazyReducer,
  '@block/badge': badgeReducer,
} as const satisfies Record<string, Reducer>;

export type CoreBlockKey = keyof typeof coreBlockReducers;
