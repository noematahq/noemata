import { LuBot, LuCpu, LuGauge } from 'react-icons/lu';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import {
  DEFAULT_LABEL,
  DEFAULT_MODEL_NAME,
  EFFORT_LABELS,
  supportedEffort,
} from './agent_models.ts';
import { selectedLabel, type Choice, type ChoiceControl } from './choice_control.ts';
import {
  ChoiceMenuButton,
  ChoiceMenuGroup,
  type ComposerControlsProps,
} from './composer_controls.tsx';
import type { ToolbarItem } from './composer_toolbar.tsx';

/**
 * Returns the agent, model, and effort selectors as toolbar items. The agent
 * selector is omitted when only one agent is offered. The effort selector
 * lists the selected model's supported levels and is omitted when the model
 * has none.
 */
export function composerControlItems({
  providers,
  provider,
  providerLocked,
  onProviderChange,
  models,
  model,
  onModelChange,
  effort,
  onEffortChange,
}: ComposerControlsProps): ToolbarItem[] {
  const modelChoices = models.map((option): Choice => {
    if (option.name !== DEFAULT_MODEL_NAME || option.label === DEFAULT_LABEL) {
      return { value: option.name, label: option.label };
    }
    // The menu names the default option; the button names the model it selects.
    return {
      value: option.name,
      label: DEFAULT_LABEL,
      hint: option.label,
      selectedLabel: option.label,
    };
  });
  const selectedModel = models.find((option) => option.name === model);
  const usedEffort = supportedEffort(selectedModel, effort);
  const offeredProviders = AGENT_PROVIDERS.filter(
    ({ id }) => providers.includes(id) || id === provider,
  );
  const agentControl: ChoiceControl = {
    key: 'agent',
    label: 'Agent',
    icon: <LuBot />,
    choices: offeredProviders.map(({ id, label }) => ({ value: id, label })),
    value: provider,
    onChange: (value) => {
      const chosen = offeredProviders.find(({ id }) => id === value);
      if (chosen) {
        onProviderChange(chosen.id);
      }
    },
    disabled: providerLocked,
  };
  const controls: ChoiceControl[] = [
    ...(offeredProviders.length < 2 ? [] : [agentControl]),
    {
      key: 'model',
      label: 'Model',
      icon: <LuCpu />,
      choices: modelChoices,
      value: model,
      onChange: onModelChange,
      disabled: false,
    },
    ...(usedEffort === undefined
      ? []
      : [
          {
            key: 'effort',
            label: 'Effort',
            icon: <LuGauge />,
            choices: (selectedModel?.effort_levels ?? []).map((level) => ({
              value: level,
              label: EFFORT_LABELS[level],
            })),
            value: usedEffort,
            onChange: (value: string) => {
              const level = selectedModel?.effort_levels?.find((candidate) => candidate === value);
              if (level) {
                onEffortChange(level);
              }
            },
            disabled: false,
          },
        ]),
  ];
  return controls.map((control) => ({
    key: control.key,
    label: selectedLabel(control),
    inline: <ChoiceMenuButton control={control} />,
    menu: <ChoiceMenuGroup control={control} />,
  }));
}
