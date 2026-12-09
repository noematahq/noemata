# Query node follow-ups

Status: backlog of open items.

- TODO: Audit table-source matching for SQL-text equality and dependencies on
  raw SQL. Match structured relation references with scope-aware identifier
  resolution. Cover qualified and quoted names, aliases, CTE shadowing, and
  equivalent formatting. Identify the matching implementation before changing
  it: `tableSources` in `resolve_query_bindings.ts` resolves context values by
  relation name; it does not compare SQL text.
- Centralize node updates in a typed API that preserves unchanged children and
  returns the original node for unchanged bodies. Avoid spreading nodes or
  their bodies at consumer call sites. Changed nodes must not inherit cached
  facts that depend on the previous body.
- Expose lazy parsing through a node-oriented, dialect-aware entry point.
  Retain string parsing inside the dialect parser. Keep parsing separate from
  context-dependent compilation and template binding. Cache fixed syntax by
  source node and dialect; include parser configuration when it affects syntax.
