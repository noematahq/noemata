import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementSteps } from '@noemata/frames/shared/blocks/nodes/blocks/steps/steps_element.ts';
import { FormStepper, StepContent } from '../form/form_stepper.tsx';
import { StepEditButton } from '../form/step_edit_button.tsx';

export const StepsComponent: ComponentElement<ElementSteps> = ({ steps, children }) => (
  <FormStepper
    steps={steps.map((step, index) => {
      const block = children?.[String(index)];
      return {
        title: step.title,
        number: index + 1,
        ...(step.description !== undefined && { description: step.description }),
        state: step.state,
        content: (
          <StepContent description={step.description} gap="md">
            {block}
          </StepContent>
        ),
        summary: block,
        edit: <StepEditButton title={step.title} disabled={false} to={step.edit} />,
      };
    })}
  />
);
