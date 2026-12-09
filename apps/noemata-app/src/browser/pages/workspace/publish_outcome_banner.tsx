import { Text } from '@chakra-ui/react';
import { LuCircleCheck, LuCircleX, LuRefreshCw } from 'react-icons/lu';
import { Banner } from '../../components/banner/banner.tsx';
import type { PublishPhase } from './publish_types.ts';

/**
 * Shows the result of the last publish attempt when it succeeded, failed, or
 * became stale.
 */
export function PublishOutcomeBanner({ phase }: { phase: PublishPhase }) {
  if ('published' in phase) {
    const { count } = phase.published;
    return (
      <Banner
        tone="success"
        icon={<LuCircleCheck />}
        title={`Published ${count === 1 ? '1 change' : `${count} changes`}`}
      >
        <Text>Everyone now sees them.</Text>
      </Banner>
    );
  }
  if ('stale' in phase) {
    return (
      <Banner
        tone="warning"
        icon={<LuRefreshCw />}
        title="Someone published while you were reviewing"
      >
        <Text>The list below is up to date, so check it again before you publish.</Text>
      </Banner>
    );
  }
  if ('failed' in phase) {
    return (
      <Banner tone="error" icon={<LuCircleX />} title="Nothing was published">
        <Text wordBreak="break-word">{phase.failed.message}</Text>
      </Banner>
    );
  }
  return null;
}
