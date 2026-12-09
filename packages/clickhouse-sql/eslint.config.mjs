import config from '@noemata/dev-config/eslint/shared';

// `corpus/` holds a ClickHouse checkout and generated corpora, not package code.
export default [{ ignores: ['corpus/**'] }, ...config];
