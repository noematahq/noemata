import { TopBarScope } from '../../components/chrome/top_bar/top_bar_scope.tsx';
import { PublishDraft } from './publish_draft.tsx';

export function PublishPage() {
  return (
    <TopBarScope label="Publish">
      <PublishDraft />
    </TopBarScope>
  );
}
