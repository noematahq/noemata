# Contributing to the Claude Code integration

## Unit tests — [`claude_code.test.ts`](./src/claude_code.test.ts)

Run anywhere, no Docker. Covers detection (with/without the `claude` binary,
parameterized over `darwin` / `linux` / `win32`) and contribution (filelog
receiver shape, `settings.json` file edit, OTLP target propagation, trace
env vars for Claude Code ≥ 2.1.x, preservation of unrelated env keys,
idempotency).

```bash
pnpm test:run packages/integrations/claude_code
```

Test helpers live in
[`packages/integration-sdk/src/testing.ts`](../../integration-sdk/src/testing.ts):
`makeTestContributeContext` builds an `IntegrationContributeContext` backed
by a throwaway-tmpdir `HOME` and an `InMemoryContributeStore`. Each test gets
its own tmp dir; no global state.
