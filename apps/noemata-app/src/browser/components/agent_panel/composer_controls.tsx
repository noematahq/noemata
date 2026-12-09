import { Button, Menu, Portal, Text, type ButtonProps } from '@chakra-ui/react';
import { LuChevronDown } from 'react-icons/lu';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentEffortLevel, AgentModelOption } from './agent_models.ts';
import { selectedLabel, type ChoiceControl } from './choice_control.ts';

export interface ComposerControlsProps {
  providers: readonly AgentProviderId[];
  provider: AgentProviderId;
  providerLocked: boolean;
  onProviderChange(provider: AgentProviderId): void;
  /** Models offered in the selector. */
  models: readonly AgentModelOption[];
  /** Selected model value (`''` = default). */
  model: string;
  onModelChange(value: string): void;
  /** Effort level to use for the selected model. */
  effort: AgentEffortLevel;
  onEffortChange(value: AgentEffortLevel): void;
}

/** A small muted button in the row of controls below the message box. */
export function ComposerButton(props: ButtonProps) {
  return <Button variant="ghost" size="xs" color="fg.muted" minW="0" gap="sm" {...props} />;
}

/** The control's choices as a radio group. */
function ChoiceRadioItems({ control }: { control: ChoiceControl }) {
  return (
    <Menu.RadioItemGroup
      value={control.value}
      onValueChange={(details) => {
        const choice = control.choices.find((candidate) => candidate.value === details.value);
        if (choice) {
          control.onChange(choice.value);
        }
      }}
    >
      {control.choices.map((choice) => (
        <Menu.RadioItem key={choice.value} value={choice.value} disabled={control.disabled}>
          {choice.label}
          {choice.hint ? (
            <Text fontSize="sm" color="fg.muted">
              {choice.hint}
            </Text>
          ) : null}
          <Menu.ItemIndicator marginLeft="auto" />
        </Menu.RadioItem>
      ))}
    </Menu.RadioItemGroup>
  );
}

/** A button that shows the selected choice and opens a menu of the choices. */
export function ChoiceMenuButton({ control }: { control: ChoiceControl }) {
  return (
    <Menu.Root positioning={{ placement: 'top-start' }}>
      <Menu.Trigger asChild>
        <ComposerButton disabled={control.disabled} aria-label={control.label}>
          {control.icon}
          <Text truncate>{selectedLabel(control)}</Text>
          <LuChevronDown />
        </ComposerButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            <ChoiceRadioItems control={control} />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/** The control's choices as a labelled group of the overflow menu. */
export function ChoiceMenuGroup({ control }: { control: ChoiceControl }) {
  return (
    <Menu.ItemGroup>
      <Menu.ItemGroupLabel>{control.label}</Menu.ItemGroupLabel>
      <ChoiceRadioItems control={control} />
    </Menu.ItemGroup>
  );
}
