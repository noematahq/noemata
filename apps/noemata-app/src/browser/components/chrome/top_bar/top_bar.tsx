import { Box, HStack, Stack } from '@chakra-ui/react';
import { useNavigate } from '@tanstack/react-router';
import { PublishButton } from '../../../pages/workspace/publish_button.tsx';
import { ICON_BUTTON_GLYPH_VAR } from '../../../ui/icon_button_glyph.ts';
import { edgeRule } from '../../../ui/rule.ts';
import { TopBarRenderer } from './top_bar_renderer.tsx';
import { useStores, useStoreSnapshot } from './top_bar_hooks.ts';
import { AgentButton } from './agent_button.tsx';
import { EditorButton } from './editor_button.tsx';
import { NotebookButton } from './notebook_button.tsx';
import { PanelsToggleButton } from './panels_toggle_button.tsx';
import { CommandButton } from './command_button.tsx';
import { DebugButton } from './debug_button.tsx';
import { LoadingIndicator } from './loading_indicator.tsx';
import { InspectToggle } from './inspect_toggle.tsx';

/** Counts draft paths that differ from the latest published revision. */
export interface DraftCounts {
  /** Paths that a publication would change. */
  changes: number;
  /** Paths changed in both the draft and the latest revision since their shared base. */
  conflicts: number;
}

interface TopBarProps {
  /** Whether the agent button is shown (the agent is available). */
  showAgent?: boolean;
  /** Whether the notebook button is shown (a writable workspace is available). */
  showNotebook?: boolean;
  /** Draft change and conflict counts, or `null` before the first status response. */
  draftCounts?: DraftCounts | null;
}

export function TopBar({ showAgent = true, showNotebook = true, draftCounts = null }: TopBarProps) {
  const navigate = useNavigate();
  const stores = useStores();
  // The button order is publish, inspect, debug, files, notebook, agent,
  // panels, then search. Inspect and debug always render, so the buttons keep
  // their positions across pages; each is disabled until the page registers it.
  // The navigation rail contains the color-mode toggle and user menu.
  const inspect = useStoreSnapshot(stores.inspect).at(-1) ?? null;
  const debug = useStoreSnapshot(stores.debug).at(-1) ?? null;

  return (
    <Box
      backgroundColor="bg.chrome"
      paddingLeft="lg"
      paddingRight="lg"
      {...edgeRule('bottom', 'border.emphasized')}
    >
      <Stack direction="row" gap="none" paddingY="sm">
        {/* `minW={0}` lets this region shrink below the trail's natural width. */}
        <Stack
          alignSelf="center"
          direction="row"
          alignItems="center"
          flexGrow={1}
          minW={0}
          gap="lg"
        >
          <Box flexGrow={1} minW={0}>
            <TopBarRenderer />
          </Box>
        </Stack>
        {/* Top-bar icon buttons draw 18px glyphs, larger than the 16px default. */}
        <Stack
          direction="row"
          gap="xs"
          alignItems="center"
          alignSelf="center"
          flexShrink={0}
          css={{ [ICON_BUTTON_GLYPH_VAR]: 'sizes.4.5' }}
        >
          {draftCounts === null ? null : (
            <>
              <PublishButton
                count={draftCounts.changes + draftCounts.conflicts}
                conflicts={draftCounts.conflicts}
                onClick={() => void navigate({ to: '/workspace/publish' })}
              />
              {/* Separates Publish from the page controls. */}
              <Box
                alignSelf="stretch"
                marginInline="xs"
                borderInlineStartWidth="1px"
                borderColor="border.emphasized"
              />
            </>
          )}
          <InspectToggle control={inspect} />
          {/*
            The panel buttons share one contiguous surface while the side region
            is shown, reading as a single tab connected to the panels below —
            each button's own gradient icon signals whether its panel is open.
            The stripe bleeds over the bar's vertical padding and its 1px bottom
            border so the surface meets the panel header as one area; individual
            open/closed state is the gradient, not the background. When hidden the
            surface is replaced by side borders marking its footprint, so the
            group stays balanced (and the neighbours don't hug it) either way.
          */}
          <HStack
            gap="xs"
            paddingX="sm"
            marginInline="xs"
            marginTop="-sm"
            marginBottom="-sm"
            paddingY="sm"
            borderInlineWidth="1px"
            borderColor="border.emphasized"
          >
            <LoadingIndicator loading={debug?.loading ?? false}>
              <DebugButton enabled={debug !== null} />
            </LoadingIndicator>
            <EditorButton />
            {showNotebook ? <NotebookButton /> : null}
            {showAgent ? <AgentButton /> : null}
            <Box
              alignSelf="stretch"
              borderInlineStartWidth="1px"
              borderStyle="dashed"
              borderColor="border.emphasized"
            />
            <PanelsToggleButton />
          </HStack>
          <CommandButton />
        </Stack>
      </Stack>
    </Box>
  );
}
