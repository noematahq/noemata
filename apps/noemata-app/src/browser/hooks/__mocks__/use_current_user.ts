import type { CurrentUserResponse } from '@noemata/specs/api/internal/auth/current_user.ts';

export function useCurrentUser(): CurrentUserResponse {
  return { user: { username: 'storybook' } };
}
