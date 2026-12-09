import { Outlet } from '@tanstack/react-router';
import { Chrome } from '../../components/chrome/chrome.tsx';
import { useLinkInterceptor } from '../../routes/use_link_interceptor.ts';
import { TopBarProvider } from '../../components/chrome/top_bar/top_bar_provider.tsx';
import { TopBarScope } from '../../components/chrome/top_bar/top_bar_scope.tsx';

export function IndexPage() {
  useLinkInterceptor();
  return (
    <TopBarProvider>
      <TopBarScope label="Home" href="/">
        <Chrome>
          <Outlet />
        </Chrome>
      </TopBarScope>
    </TopBarProvider>
  );
}
