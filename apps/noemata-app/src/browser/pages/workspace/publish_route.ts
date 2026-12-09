import { createLazyRoute } from '@tanstack/react-router';
import { PublishPage } from './publish_page.tsx';

export const PublishPageRoute = createLazyRoute('/index/workspace/publish')({
  component: PublishPage,
});
