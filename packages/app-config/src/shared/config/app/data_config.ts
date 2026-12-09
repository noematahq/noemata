import { ts } from '@noemata/tinyschema';

export interface DataConfig {
  dir: string;
}

export const dataConfigSchema = ts.exact<DataConfig>()(
  ts.robject({
    dir: ts.string({
      description: 'Data directory configuration',
    }),
  }),
);
