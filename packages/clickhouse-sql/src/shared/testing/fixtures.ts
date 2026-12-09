import { readFileSync } from 'node:fs';

/** The SQL Noemata's own frame packs generate: 1,607 statements, eight of them invalid on purpose. */
export function noemataStatements(): string[] {
  return JSON.parse(
    readFileSync(new URL('../../../corpus/fixtures/noemata.json', import.meta.url), 'utf8'),
  ) as string[];
}

/** Pairs ClickHouse confirmed print back to the same AST; see `scripts/verify_roundtrip.ts --freeze`. */
export function verifiedRoundTrips(): { original: string; printed: string }[] {
  return JSON.parse(
    readFileSync(new URL('../../../corpus/fixtures/roundtrip.json', import.meta.url), 'utf8'),
  ) as { original: string; printed: string }[];
}
