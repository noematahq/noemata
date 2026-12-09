import { Box, Button, HStack, Input, Stack, Text } from '@chakra-ui/react';
import { useState } from 'react';
import { LuTriangleAlert, LuUndo2, LuUpload } from 'react-icons/lu';
import type { RequiredVersionBumpDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { edgeRule } from '../../ui/rule.ts';
import { Tooltip } from '../../ui/tooltip.tsx';
import { Banner } from '../../components/banner/banner.tsx';
import { WORKSPACE_COLUMN } from './workspace_column.ts';

/**
 * Renders the revision message and the discard and publish actions at the page
 * bottom, aligned with the page column. When publishing is blocked, the
 * disabled button's tooltip gives the reason. A warning banner appears above
 * the actions when a publication raises the required schema version or records
 * different schemas for the served version. Publishing approves that change.
 */
export function PublishBar({
  count,
  onPublish,
  onDiscardAll,
  blocked,
  publishing,
  bump,
}: {
  /** The number of changes a publication would make. */
  count: number;
  /**
   * Publishes the draft with the revision message, which may be empty.
   * `bumpRequiredVersion` is `true` when `bump` is shown in the warning banner.
   */
  onPublish: (message: string, bumpRequiredVersion: boolean) => void;
  /** Opens the confirmation to discard every draft change. */
  onDiscardAll: () => void;
  /** The reason publishing is unavailable, or `null` when the user can publish. */
  blocked: string | null;
  publishing: boolean;
  /** The bump a publication makes, or `null` when it needs no warning. */
  bump: RequiredVersionBumpDTO | null;
}) {
  // Unmounting the bar after publication clears the revision message.
  const [message, setMessage] = useState('');
  return (
    <Box paddingY="md" bg="bg.chrome" {...edgeRule('top', 'border.emphasized')}>
      {/* The gap below the banner matches the bar's bottom padding. */}
      <Stack gap="md" {...WORKSPACE_COLUMN}>
        {bump === null ? null : (
          <Banner tone="warning" icon={<LuTriangleAlert />} title={bump.summary}>
            <Text>{bump.detail}</Text>
          </Banner>
        )}
        <HStack gap="md">
          <Input
            flex="1"
            minW="0"
            placeholder="Describe your changes (optional)"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            disabled={publishing}
          />
          <Button variant="secondary" flexShrink={0} disabled={publishing} onClick={onDiscardAll}>
            <LuUndo2 />
            Discard all
          </Button>
          <Tooltip content={blocked} disabled={blocked === null} openDelay={0} showArrow>
            {/* A disabled button receives no pointer events, so the tooltip hangs
                on this wrapper, and the button lets the pointer through to it.
                While blocked, the wrapper takes focus so keyboard users can read
                the reason too. */}
            <Box as="span" display="inline-flex" tabIndex={blocked === null ? undefined : 0}>
              <Button
                variant="primary"
                flexShrink={0}
                disabled={blocked !== null}
                pointerEvents={blocked === null ? undefined : 'none'}
                loading={publishing}
                loadingText="Publishing…"
                onClick={() => onPublish(message, bump !== null)}
              >
                <LuUpload />
                Publish {count === 1 ? '1 change' : `${count} changes`}
              </Button>
            </Box>
          </Tooltip>
        </HStack>
      </Stack>
    </Box>
  );
}
