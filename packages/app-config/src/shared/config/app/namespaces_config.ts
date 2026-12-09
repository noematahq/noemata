import { ts } from '@noemata/tinyschema';

export interface NamespacesConfig {
  enabled: boolean;
}

export const namespacesConfigSchema = ts.exact<NamespacesConfig>()(
  ts.robject({
    enabled: ts.boolean(),
  }),
);
