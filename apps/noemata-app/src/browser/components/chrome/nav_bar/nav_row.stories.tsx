import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuHouse, LuLayoutDashboard } from 'react-icons/lu';
import { StoryRouter } from '../../elements/testing/story_router.tsx';
import { DisclosureButton } from './disclosure_button.tsx';
import { NavRow } from './nav_row.tsx';
import { navNodeIcon } from './nav_node_display.tsx';

const meta = preview.meta({
  title: 'Chrome/NavRow',
  component: NavRow,
  parameters: { layout: 'padded' },
});

/** Where the user "is". The router marks the row that names it, and no other. */
const CURRENT_PATH = '/@frames/services/checkout';

const AMBIENT = { from: 'now-15m', to: 'now' };

function frame(path: string) {
  return { to: `/@frames/${path}`, search: AMBIENT };
}

function rail(children: ReactNode) {
  return function RailStory() {
    return (
      <StoryRouter pathname={`${CURRENT_PATH}?from=now-15m&to=now`}>
        <Box width="72" bg="bg" color="fg" padding="sm">
          {children}
        </Box>
      </StoryRouter>
    );
  };
}

export const Rows = meta.story({
  name: 'A branch, with the current row marked',
  render: rail(
    <>
      <NavRow icon={<LuHouse />} label="Home" target={{ to: '/', search: {} }} />
      <NavRow
        depth={0}
        icon={navNodeIcon({ id: 'services', kind: 'group' })}
        label="Services"
        target={frame('services')}
        trailing={<DisclosureButton expanded label="Services" onToggle={() => {}} />}
      />
      <NavRow
        depth={1}
        muted
        icon={navNodeIcon({ id: 'services', kind: 'group' })}
        label="{ServiceName}"
        onClick={() => {}}
        trailing={<DisclosureButton expanded label="{ServiceName}" onToggle={() => {}} />}
      />
      {/* The current page: its innermost guide is the marker. */}
      <NavRow
        depth={2}
        icon={<LuLayoutDashboard />}
        label="checkout"
        target={frame('services/checkout')}
        trailing={<DisclosureButton expanded label="checkout" onToggle={() => {}} />}
      />
      <NavRow
        depth={3}
        icon={navNodeIcon({ id: 'services', kind: 'frame' })}
        label="Logs"
        target={frame('services/checkout/logs')}
      />
      <NavRow
        depth={3}
        icon={navNodeIcon({ id: 'services', kind: 'frame' })}
        label="Traces"
        target={frame('services/checkout/traces')}
      />
      <NavRow
        depth={2}
        icon={<LuLayoutDashboard />}
        label="payment"
        target={frame('services/payment')}
        trailing={<DisclosureButton expanded={false} label="payment" onToggle={() => {}} />}
      />
    </>,
  ),
});

export const CurrentAtDepthZero = meta.story({
  name: 'Current row at depth 0, marked by the gutter bar',
  render: rail(
    <>
      <NavRow
        icon={navNodeIcon({ id: 'services', kind: 'frame' })}
        label="Checkout"
        target={frame('services/checkout')}
      />
      <NavRow
        icon={navNodeIcon({ id: 'services', kind: 'frame' })}
        label="Payment"
        target={frame('services/payment')}
      />
    </>,
  ),
});

export const NoTarget = meta.story({
  name: 'Rows with nowhere to go',
  render: rail(
    <>
      <NavRow muted icon={navNodeIcon({ id: 'services', kind: 'group' })} label="Waypoint" />
      <NavRow muted label="Could not load" />
    </>,
  ),
});

export const RouteIcons = meta.story({
  name: 'Pages, inherited routes, authored icons, and Markdown files',
  render: rail(
    <>
      <NavRow
        icon={navNodeIcon({ id: 'services', kind: 'page' })}
        label="Page"
        target={frame('services/checkout')}
      />
      <NavRow
        icon={navNodeIcon({ id: 'services/{ServiceName}/+/logs', kind: 'page' })}
        label="Inherited route"
        target={frame('services/checkout/+/logs')}
      />
      <NavRow
        icon={navNodeIcon({ id: 'services/{ServiceName}/+/detections', kind: 'page' }, 'siren')}
        label="Inherited route with an icon"
        target={frame('services/checkout/+/detections')}
      />
      <NavRow
        icon={navNodeIcon({ id: 'services', kind: 'file' })}
        label="README.md"
        target={frame('services/checkout/README.md')}
      />
    </>,
  ),
});
