import { Button, Code, HStack, Text } from '@chakra-ui/react';
import { LuKeyRound } from 'react-icons/lu';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import { agentProvider, type AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { CopyButton } from '../../ui/copy_button.tsx';
import { Banner } from '../banner/banner.tsx';

export interface AgentLoginBannerProps {
  provider: AgentProviderId;
  login: AgentLoginRequired;
  checking: boolean;
  /** Checks the login again. Undefined when the provider has no login check. */
  onCheck: (() => void) | undefined;
}

/** Shows why the agent needs a login and lists its sign-in commands. */
export function AgentLoginBanner({ provider, login, checking, onCheck }: AgentLoginBannerProps) {
  const { label, login: inputs } = agentProvider(provider);
  return (
    <Banner
      tone="error"
      icon={<LuKeyRound />}
      title={`${label} needs a new login`}
      role="alert"
      marginTop="md"
    >
      <Text color="fg.muted">{login.message}</Text>
      <Text>In a terminal on the machine that runs the Noemata server, enter:</Text>
      {inputs.map((input) => (
        <HStack key={input} gap="xs">
          <Code flex="1">{input}</Code>
          <CopyButton value={input} label={`Copy ${input}`} />
        </HStack>
      ))}
      {onCheck ? (
        <Button variant="secondary" alignSelf="start" loading={checking} onClick={onCheck}>
          Check again
        </Button>
      ) : (
        <Text color="fg.muted">Then send your message again.</Text>
      )}
    </Banner>
  );
}
