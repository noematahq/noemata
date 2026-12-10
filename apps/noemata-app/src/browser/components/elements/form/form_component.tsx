import { Box, Button, Flex, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { Fragment, type ReactNode } from 'react';
import { LuCircleX } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementForm,
  ElementFormField,
  ElementFormSubmit,
  ElementFormStep,
} from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import { isSecretReference } from '@noemata/frames-schema/secrets/secret_reference.ts';
import { Banner } from '../../banner/banner.tsx';
import { FormFieldControl } from './form_field_control.tsx';
import { FormStepper, StepContent, type StepperStep } from './form_stepper.tsx';
import { StepEditButton } from './step_edit_button.tsx';

/** A field value as a finished step's summary shows it. */
function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return '—';
  }
  if (isSecretReference(value)) {
    return value['@expr/secret'];
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? '—' : value.map(String).join(', ');
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }
  return String(value);
}

/**
 * Whether a field takes half the form's width. Durations, numbers, dates, and
 * checkboxes hold short values; a run of them fills a row two at a time.
 */
function isCompact(field: ElementFormField): boolean {
  return (
    'duration' in field.input ||
    'number' in field.input ||
    'date' in field.input ||
    'confirm' in field.input
  );
}

/** One row per field of a finished step, with the field's title and value. */
function StepSummary({ step }: { step: ElementFormStep }) {
  return (
    <Grid templateColumns="max-content minmax(0, 1fr)" columnGap="md" rowGap="xs" textStyle="sm">
      {step.fields.map((field: ElementFormField) => (
        <Fragment key={field.key}>
          <Text color="fg.muted">{field.title}</Text>
          <Text truncate>{displayValue(field.value)}</Text>
        </Fragment>
      ))}
    </Grid>
  );
}

/**
 * Shows a submit-step error and a button for each field step. Each button
 * returns to that step while keeping its values.
 */
function StepError({
  message,
  returnTo,
  steps,
  onEdit,
  disabled,
}: {
  message: string;
  /** Title of the submit step, which the user returns to after editing. */
  returnTo: string;
  steps: ElementFormStep[];
  onEdit: (step: number) => void;
  disabled: boolean;
}) {
  return (
    <Banner tone="error" role="alert" icon={<LuCircleX />} title={message}>
      <Stack gap="sm">
        <Text textStyle="sm" color="fg.muted">
          Change the values in a step and continue to {returnTo} again.
        </Text>
        <HStack gap="sm" wrap="wrap">
          {steps.map((step, index) => (
            <Button
              key={index}
              size="xs"
              variant="secondary"
              disabled={disabled}
              onClick={() => onEdit(index)}
            >
              Edit {step.title}
            </Button>
          ))}
        </HStack>
      </Stack>
    </Banner>
  );
}

/** A primary button that runs `submit`. */
function SubmitButton({ submit }: { submit: ElementFormSubmit }) {
  return (
    <Button
      size="sm"
      variant="primary"
      loading={submit.busy}
      disabled={submit.disabled}
      onClick={submit.onSubmit}
      aria-haspopup={submit.ariaHasPopup}
      aria-expanded={submit.ariaExpanded}
    >
      {submit.title}
    </Button>
  );
}

export const FormComponent: ComponentElement<ElementForm> = ({
  wizard,
  submitStep,
  completedSteps,
  steps,
  submit,
  children,
}) => {
  // A running submit locks the fields and every control that leaves the current step.
  const disabled = submit.busy || submitStep?.submit.busy === true || wizard?.busy === true;
  const fieldsOf = (index: number): ReactNode => {
    const step = steps[index]!;
    const nodes = children?.steps?.[String(index)];
    return (
      <Stack gap="md">
        <Grid
          templateColumns="repeat(2, minmax(0, 1fr))"
          columnGap="lg"
          rowGap="md"
          alignItems="start"
        >
          {step.fields.map((field, fieldIndex) => (
            <Fragment key={field.key}>
              {field.group !== undefined && field.group !== step.fields[fieldIndex - 1]?.group ? (
                <Text
                  gridColumn="1 / -1"
                  textStyle="label"
                  color="fg.muted"
                  paddingTop={fieldIndex === 0 ? undefined : 'sm'}
                >
                  {field.group}
                </Text>
              ) : null}
              <Box
                gridColumn={isCompact(field) ? undefined : '1 / -1'}
                // A checkbox has no label above it, so it centres on its row's inputs.
                alignSelf={'confirm' in field.input ? 'center' : undefined}
                minW="0"
              >
                <FormFieldControl
                  field={field}
                  preview={nodes?.fields?.[field.key]}
                  disabled={disabled}
                />
              </Box>
            </Fragment>
          ))}
        </Grid>
        {nodes?.preview}
      </Stack>
    );
  };
  const submitButton = <SubmitButton submit={submit} />;
  const backButton = wizard && (
    <Button size="sm" variant="secondary" disabled={disabled} onClick={wizard.back}>
      Back
    </Button>
  );

  const body =
    wizard === null ? (
      <Stack gap="lg">
        {fieldsOf(0)}
        <HStack>{submitButton}</HStack>
      </Stack>
    ) : (
      <FormStepper
        steps={[
          ...completedSteps.map((step, index): StepperStep => ({
            title: step.title,
            number: index + 1,
            state: 'done',
            content: null,
            summary: children?.completed?.[String(index)],
            edit: <StepEditButton title={step.title} disabled={disabled} to={step.edit} />,
          })),
          ...steps.map((step, index): StepperStep => {
            const state =
              index === wizard.active ? 'current' : index < wizard.active ? 'done' : 'upcoming';
            const last = index === steps.length - 1;
            return {
              title: step.title,
              number: completedSteps.length + index + 1,
              ...(step.description !== undefined && { description: step.description }),
              state,
              content: (
                <StepContent description={step.description} gap="lg">
                  {fieldsOf(index)}
                  <HStack gap="sm" paddingTop="md">
                    {index > 0 && backButton}
                    {last ? (
                      submitButton
                    ) : (
                      <Button size="sm" variant="primary" disabled={disabled} onClick={wizard.next}>
                        Next
                      </Button>
                    )}
                  </HStack>
                </StepContent>
              ),
              summary: <StepSummary step={step} />,
              edit: (
                <StepEditButton
                  title={step.title}
                  disabled={disabled}
                  onClick={() => wizard.edit(index)}
                />
              ),
            };
          }),
          ...(submitStep === null
            ? []
            : [
                {
                  title: submitStep.title,
                  number: completedSteps.length + steps.length + 1,
                  ...(submitStep.description !== undefined && {
                    description: submitStep.description,
                  }),
                  state: wizard.active === steps.length ? 'current' : 'upcoming',
                  content: (
                    <StepContent description={submitStep.description} gap="lg">
                      {children?.submitStep}
                      {submitStep.error !== undefined && (
                        <StepError
                          message={submitStep.error}
                          returnTo={submitStep.title}
                          steps={steps}
                          onEdit={wizard.edit}
                          disabled={disabled}
                        />
                      )}
                      <HStack gap="sm" paddingTop="md">
                        {backButton}
                        <SubmitButton submit={submitStep.submit} />
                      </HStack>
                      {children?.success}
                    </StepContent>
                  ),
                  summary: null,
                  edit: null,
                } satisfies StepperStep,
              ]),
        ]}
      />
    );

  return (
    <Stack gap="lg">
      {children?.block}
      <Flex gap="xl" align="flex-start" wrap="wrap">
        {/* Field values are short, so the form keeps a reading width beside a wide preview. */}
        <Box flex="1" minW="2xs" maxW="2xl">
          {body}
        </Box>
        {children?.preview !== undefined && (
          <Box flex="1" minW="2xs">
            {children.preview}
          </Box>
        )}
      </Flex>
      {children?.detail}
    </Stack>
  );
};
