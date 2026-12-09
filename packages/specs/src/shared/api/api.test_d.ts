import { expectTypeOf, test } from 'vitest';
import type { ClientResponseOf, ExtractRequestBody, OperationAt } from '@noemata/tinyschema/oats';
import type { APISpec, LoginSpec, LogoutSpec } from './api.ts';

test('login preserves required nested credentials', () => {
  type Body = ExtractRequestBody<typeof LoginSpec.post>;
  type Credentials = {
    basic: { username: string; password: string };
  };
  expectTypeOf<Body>().toExtend<Credentials>();
  expectTypeOf<Credentials>().toExtend<Body>();
  expectTypeOf<{ basic: { username: string } }>().not.toExtend<Body>();
  expectTypeOf<{}>().not.toExtend<Body>();
});

test('auth responses preserve the acknowledgement literal', () => {
  type LoginResponse = ClientResponseOf<typeof LoginSpec.post>;
  type LogoutResponse = ClientResponseOf<typeof LogoutSpec.post>;
  type Acknowledgement = {
    status: 200;
    data: { acknowledged: true };
  };
  expectTypeOf<LoginResponse>().toExtend<Acknowledgement>();
  expectTypeOf<Acknowledgement>().toExtend<LoginResponse>();
  expectTypeOf<LogoutResponse>().toEqualTypeOf<LoginResponse>();
  expectTypeOf<{ status: 200; data: { acknowledged: false } }>().not.toExtend<LoginResponse>();
});

test('API routes preserve the auth operation types', () => {
  expectTypeOf<OperationAt<APISpec, '/internal/auth/login', 'post'>>().toEqualTypeOf<
    typeof LoginSpec.post
  >();
  expectTypeOf<OperationAt<APISpec, '/internal/auth/logout', 'post'>>().toEqualTypeOf<
    typeof LogoutSpec.post
  >();
  expectTypeOf<'/invalid'>().not.toExtend<keyof APISpec['paths']>();
});
