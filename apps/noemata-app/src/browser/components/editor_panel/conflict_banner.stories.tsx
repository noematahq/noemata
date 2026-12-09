import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ConflictBanner } from './conflict_banner.tsx';

const meta = preview.meta({
  title: 'Editor/Conflict banner',
  component: ConflictBanner,
  parameters: { layout: 'padded' },
});

export const Modified = meta.story({
  render: () => (
    <ConflictBanner
      conflict={{ type: 'modified', theirContents: '{}' }}
      onAcceptRemote={() => {}}
      onKeepLocal={() => {}}
    />
  ),
});

export const Deleted = meta.story({
  render: () => (
    <ConflictBanner
      conflict={{ type: 'deleted' }}
      onAcceptRemote={() => {}}
      onKeepLocal={() => {}}
    />
  ),
});
