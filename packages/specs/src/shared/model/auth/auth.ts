import { ts } from '@noemata/tinyschema';

export interface BasicAuth {
  username: string;
  password: string;
}

interface ApiKeyAuth {
  api_key: string;
  id?: string;
}

interface BearerTokenAuth {
  bearer_token: string;
}

export const basicAuthSchema = ts.exact<BasicAuth>()(
  ts.robject({
    username: ts.string(),
    password: ts.string(),
  }),
);

export type AnyAuth = BasicAuth | ApiKeyAuth | BearerTokenAuth;
