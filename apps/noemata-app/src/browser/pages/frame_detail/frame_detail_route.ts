import { createLazyRoute } from '@tanstack/react-router';
import { FrameDetailPage } from './frame_detail_page.tsx';

export const FrameDetailPageRoute = createLazyRoute('/index/@frames/$')({
  component: FrameDetailPage,
});
