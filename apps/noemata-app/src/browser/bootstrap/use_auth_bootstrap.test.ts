import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { AuthBootstrapContext } from './auth_bootstrap_context.ts';
import { useAuthBootstrap } from './use_auth_bootstrap.ts';

it('exposes the complete route bootstrap and follows updated loader data', () => {
  let bootstrap: AuthContextResponse = {
    authenticated: true,
    methods: { basic: true },
    deployment: { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default' } },
    file_layers: [
      {
        id: 'disk',
        serves: { patterns: ['**/*'], exclude: [] },
        writes: { patterns: ['**/*'], exclude: [] },
        poll: false,
        revision: null,
      },
    ],
    file_cache: { scope: 'first' },
    user: { username: 'alice' },
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(AuthBootstrapContext, { value: bootstrap }, children);
  const { result, rerender, unmount } = renderHook(() => useAuthBootstrap(), { wrapper });
  try {
    expect(result.current).toBe(bootstrap);
    bootstrap = {
      ...bootstrap,
      file_cache: { scope: 'second' },
      user: { username: 'bob' },
    };
    rerender();
    expect(result.current).toBe(bootstrap);
  } finally {
    unmount();
  }
});
