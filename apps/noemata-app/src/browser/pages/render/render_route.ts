import { createLazyRoute } from '@tanstack/react-router';
import { RenderPage } from './render_page.tsx';

export const RenderPageRoute = createLazyRoute('/render/@frames/$')({
  component: RenderPage,
});
