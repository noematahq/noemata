import type { Component } from '@noemata/frames/browser/components/component.ts';
import { AccordionComponent } from './accordion/accordion_component.tsx';
import { BadgeComponent } from './badge/badge_component.tsx';
import { BoxComponent } from './box/box_component.tsx';
import { ButtonComponent } from './button/button_component.tsx';
import { CheckboxComponent } from './checkbox/checkbox_component.tsx';
import { DrawerComponent } from './drawer/drawer_component.tsx';
import { FacetComponent } from './facet/facet_component.tsx';
import { FragmentComponent } from './fragment/fragment_component.tsx';
import { GridComponent } from './grid/grid_component.tsx';
import { GridItemComponent } from './grid/grid_item_component.tsx';
import { IconComponent } from './icon/icon_component.tsx';
import { InspectableComponent } from './inspectable/inspectable_component.tsx';
import { LayersComponent } from './layers/layers_component.tsx';
import { LazyComponent } from './lazy/lazy_component.tsx';
import { LinkComponent } from './link/link_component.tsx';
import { OptionComponent } from './option/option_component.tsx';
import { PageComponent } from './page/page_component.tsx';
import { PaginationComponent } from './pagination/pagination_component.tsx';
import { PanelComponent } from './panel/panel_component.tsx';
import { ProgressComponent } from './progress/progress_component.tsx';
import { RedirectComponent } from './redirect/redirect_component.tsx';
import { SidebarComponent } from './sidebar/sidebar_component.tsx';
import { StackComponent } from './stack/stack_component.tsx';
import { SwitchComponent } from './switch/switch_component.tsx';
import { EmptyComponent } from './empty/empty_component.tsx';
import { SkeletonComponent } from './skeleton/skeleton_component.tsx';
import { StepsComponent } from './steps/steps_component.tsx';
import { TabsComponent } from './tabs/tabs_component.tsx';
import { TextComponent } from './text/text_component.tsx';
import { TooltipComponent } from './tooltip/tooltip_component.tsx';

type AnyComponent = Component<any>;

export const coreComponents = {
  '@element/accordion': AccordionComponent,
  '@element/badge': BadgeComponent,
  '@element/box': BoxComponent,
  '@element/button': ButtonComponent,
  '@element/checkbox': CheckboxComponent,
  '@element/drawer': DrawerComponent,
  '@element/facet': FacetComponent,
  '@element/fragment': FragmentComponent,
  '@element/grid': GridComponent,
  '@element/grid_item': GridItemComponent,
  '@element/icon': IconComponent,
  '@element/inspectable': InspectableComponent,
  '@element/layers': LayersComponent,
  '@element/lazy': LazyComponent,
  '@element/link': LinkComponent,
  '@element/option': OptionComponent,
  '@element/page': PageComponent,
  '@element/pagination': PaginationComponent,
  '@element/panel': PanelComponent,
  '@element/progress': ProgressComponent,
  '@element/redirect': RedirectComponent,
  '@element/sidebar': SidebarComponent,
  '@element/stack': StackComponent,
  '@element/switch': SwitchComponent,
  '@element/skeleton': SkeletonComponent,
  '@element/empty': EmptyComponent,
  '@element/steps': StepsComponent,
  '@element/tabs': TabsComponent,
  '@element/text': TextComponent,
  '@element/tooltip': TooltipComponent,
} as const satisfies Record<string, AnyComponent>;

export type CoreComponentKey = keyof typeof coreComponents;
