import { it } from 'vitest';

JSON.parse('{');

it('never runs', () => {});
