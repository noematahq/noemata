import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';

export interface Auth {
  login(username: string, password: string): Promise<void>;
  logout(): Promise<void>;
  getContext(): Promise<AuthContextResponse>;
}
