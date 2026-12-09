import { useLoaderData } from '@tanstack/react-router';
import { useMemo } from 'react';
import type { CurrentUserResponse } from '@noemata/specs/api/internal/auth/current_user.ts';

export function useCurrentUser(): CurrentUserResponse {
  const { user } = useLoaderData({ from: '/index' });
  return useMemo(() => ({ user }), [user]);
}
