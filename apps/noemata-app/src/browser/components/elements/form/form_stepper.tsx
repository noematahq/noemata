import { Box, Circle, Flex, Icon, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuCheck } from 'react-icons/lu';
import type { ElementStepState as StepState } from '@noemata/frames/shared/blocks/nodes/blocks/steps/steps_element.ts';

/** The content of a current step: its description, if any, above `children`. */
export function StepContent(props: {
  description: string | undefined;
  gap: 'md' | 'lg';
  children: ReactNode;
}) {
  return (
    <Stack gap={props.gap}>
      {props.description !== undefined && (
        <Text textStyle="xs" color="fg.muted">
          {props.description}
        </Text>
      )}
      {props.children}
    </Stack>
  );
}

export interface StepperStep {
  title: string;
  /** The step's position, counting from 1. */
  number: number;
  description?: string;
  state: StepState;
  /** Shown under the title while the step is current. */
  content: ReactNode;
  /** Shown under the title once the step is done. */
  summary: ReactNode;
  /** Shown beside the title once the step is done, such as an edit button. */
  edit: ReactNode;
}

/**
 * The numbered circle beside a step: filled in the foreground colour
 * while current, a check on the success colour once done, and outlined before.
 */
function StepMarker({ state, number }: { state: StepState; number: number }) {
  if (state === 'done') {
    return (
      <Circle size="6" bg="fg.success" color="bg">
        <Icon boxSize="3.5">
          <LuCheck />
        </Icon>
      </Circle>
    );
  }
  return (
    <Circle
      size="6"
      textStyle="xs"
      fontWeight="semibold"
      {...(state === 'current'
        ? { bg: 'fg', color: 'bg' }
        : { borderWidth: '1px', borderColor: 'border.emphasized', color: 'fg.muted' })}
    >
      {number}
    </Circle>
  );
}

/**
 * Renders steps vertically with a numbered marker and connecting rail. The
 * current step shows its content. Done steps show summaries and edit actions.
 * Upcoming steps show their descriptions.
 */
export function FormStepper({ steps }: { steps: StepperStep[] }) {
  return (
    <Stack gap="none">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        return (
          <Flex key={index} gap="md">
            <Flex direction="column" align="center" gap="xs">
              <StepMarker state={step.state} number={step.number} />
              {!last && (
                <Box
                  flex="1"
                  w="0.5"
                  minH="4"
                  // Ends the rail the same distance from the next marker as it starts from this one.
                  mb="xs"
                  bg={step.state === 'done' ? 'fg.success' : 'border'}
                />
              )}
            </Flex>
            <Stack gap="sm" flex="1" minW="0" pb={last ? 'none' : 'xl'}>
              <Flex gap="sm" minH="6" alignItems="center">
                <Text
                  fontWeight={step.state === 'current' ? 'semibold' : 'medium'}
                  color={step.state === 'upcoming' ? 'fg.muted' : 'fg'}
                >
                  {step.title}
                </Text>
                {step.state === 'done' && step.edit}
              </Flex>
              {step.state === 'current' && step.content}
              {/* Keeps inline summaries, such as links, at their content width. */}
              {step.state === 'done' && <Box>{step.summary}</Box>}
              {step.state === 'upcoming' && step.description !== undefined && (
                <Text textStyle="xs" color="fg.muted">
                  {step.description}
                </Text>
              )}
            </Stack>
          </Flex>
        );
      })}
    </Stack>
  );
}
