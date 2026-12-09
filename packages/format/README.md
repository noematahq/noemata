# Format

- Import format types and `DEFAULT_DATE_PATTERN` from `@noemata/format/format.ts`.
- Import `getFormatter` and individual formatter factories from `@noemata/format/format_utils.ts`. The package has no root barrel and does not depend on the frame engine or tables.
- Use `'duration'` for millisecond inputs and `'rate'` for per-second inputs. Set `input` and `output` explicitly in object forms to change units: `{ duration: { input: 'seconds', output: 'minutes' } }`.
- Use `{ bytes: { base: 'binary' } }` for 1024-based units; the default is 1000-based units.
- Date formatters render epoch milliseconds in UTC. Pass an explicit `relative.now` to `getDateFormatter` when using relative dates; `getFormatter` uses wall-clock time when that reference is omitted.
- Keep authored JSON Schema validation in `@noemata/frames-schema`. Table metadata imports format types without loading formatter implementations.
- Run `pnpm test:run packages/format --reporter=dot` to validate formatting behavior.
