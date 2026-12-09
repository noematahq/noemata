import { Box, chakra, HStack, Icon } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuChevronDown, LuX } from 'react-icons/lu';

/**
 * A compact bordered chip — icon + label with optional picker and clear
 * affordances. Used for notebook-cell metadata controls (frame, time window)
 * and table-local filter chips.
 *
 * - With a value: a bordered chip — icon + label; a dropdown caret appears when
 *   `onClick` opens a picker, and an *attached* clear (×) segment appears when
 *   `onClear` is set, squared between them so they read as one control.
 * - With an `inherited` value: the same chip, dashed and muted — the value
 *   applies but was not set here (a notebook cell showing the window its frame
 *   resolves). It reads between the two states it sits between, borrowing the
 *   empty affordance's dashed border to say "nothing pinned".
 * - Without a value: a dashed, icon-only affordance (the chip's `icon`) that
 *   opens the same picker; `placeholder` is its accessible label.
 *
 * Read-only chips (no handlers) render the same shells without interactivity.
 * Clicks are kept from bubbling so an enclosing clickable row (e.g. a notebook
 * cell's collapse toggle) doesn't also activate.
 */
export function HeaderChip({
  icon,
  label,
  inherited,
  placeholder,
  title,
  onClick,
  onClear,
}: {
  icon: ReactNode;
  /** The current value; when absent the dashed `placeholder` affordance shows. */
  label?: string;
  /** Render `label` as derived-not-set: dashed border, muted text. */
  inherited?: boolean;
  /** Accessible label for the empty, icon-only affordance (e.g. "Set frame"). */
  placeholder?: string;
  title?: string;
  /** Opens the picker. Omit for a static (read-only) chip. */
  onClick?(): void;
  /** Clears the value. Shown only when there is a `label` and a handler. */
  onClear?(): void;
}) {
  const stop = (event: React.MouseEvent) => event.stopPropagation();

  // Empty: a dashed, icon-only affordance to add the binding.
  if (label == null) {
    return (
      <chakra.button
        type="button"
        layerStyle="interactive"
        display="grid"
        placeItems="center"
        boxSize="7"
        flexShrink={0}
        borderWidth="1px"
        borderStyle="dashed"
        borderColor="border"
        borderRadius="xs"
        color="fg.subtle"
        aria-label={placeholder}
        title={title ?? placeholder}
        disabled={onClick == null}
        _disabled={{ cursor: 'default' }}
        onClick={
          onClick
            ? (event) => {
                stop(event);
                onClick();
              }
            : undefined
        }
        onMouseDown={stop}
      >
        <Icon boxSize="3.5">{icon}</Icon>
      </chakra.button>
    );
  }

  const showClear = onClear != null;

  return (
    <HStack
      as="span"
      gap="none"
      minW={0}
      height="7"
      borderWidth="1px"
      borderStyle={inherited ? 'dashed' : 'solid'}
      borderColor="border"
      borderRadius="xs"
      overflow="hidden"
      bg="bg"
      fontSize="sm"
      title={title}
    >
      <chakra.button
        type="button"
        layerStyle="interactive"
        display="flex"
        alignItems="center"
        gap="xs"
        minW={0}
        height="full"
        overflow="hidden"
        paddingInlineStart="sm"
        paddingInlineEnd={onClick ? 'xs' : 'sm'}
        disabled={onClick == null}
        _disabled={{ cursor: 'default' }}
        onClick={
          onClick
            ? (event) => {
                stop(event);
                onClick();
              }
            : undefined
        }
        onMouseDown={stop}
      >
        <Icon boxSize="3.5" flexShrink={0} color="fg.muted">
          {icon}
        </Icon>
        <chakra.span truncate minW={0} color={inherited ? 'fg.muted' : 'fg'}>
          {label}
        </chakra.span>
        {onClick ? (
          <Icon boxSize="3" flexShrink={0} color="fg.muted">
            <LuChevronDown />
          </Icon>
        ) : null}
      </chakra.button>
      {showClear ? (
        <>
          <Box width="1px" alignSelf="stretch" bg="border" flexShrink={0} />
          <chakra.button
            type="button"
            layerStyle="interactive"
            display="grid"
            placeItems="center"
            height="full"
            paddingInline="xs"
            aria-label="Clear"
            onClick={(event) => {
              stop(event);
              onClear();
            }}
            onMouseDown={stop}
          >
            <Icon boxSize="3" color="fg.subtle">
              <LuX />
            </Icon>
          </chakra.button>
        </>
      ) : null}
    </HStack>
  );
}
