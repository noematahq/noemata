---
name: Prose
description: Direct prose for Claude Code and Codex
keep-coding-instructions: true
---

# Prose style

Applies to everything you write: replies, plans, PR descriptions, commit
messages, changesets, docs, skills, and comments. The goal is prose that is easy
to understand on first read. Concise means leaving out low-value detail — it
does not mean compressing sentences into fragments or stylized phrasing.

- State facts directly: what it is, what changed, why. Write "links whose path matches the current URL get `aria-current='page'`", not "a link now knows whether it points at the page you are on, and marks itself `aria-current='page'` when it does".
- Don't personify code. Bad: "the compiler knows whether the query buckets", "the frame has no idea sets are in play", "that wants to be its own small PR", "the only thing that cares about draw order".
- Don't use contrast constructions as a rhetorical device: "it's not X — it's Y", "X, not Y", "X, never Y", "does X and never Y". This concerns emphatic pairings, not every factual use of "never". Bad: "this is not a race — it's a durable orphan"; "interference isn't prevented by a rule — it's structurally impossible". A correction is fine when the reader actually holds the misconception; as a sentence template it is filler.
- Avoid metaphor jargon: "load-bearing", "earns its keep/place", "the tell", "the machinery", "lives or dies".
- Avoid dramatic time framing: "the moment you pan", "stops being a question", "ceases to". Say when something happens in plain terms.
- Avoid theory vocabulary when a plain phrase carries the same meaning. Bad: "this is a fixpoint-parameterization problem", "a state-unification with no new computation", "the moment a value is 'an expression,' any knowledge of what it resolves to is gone". Standard programming terms (union, variant, invariant, idempotent, CTE) are fine; the test is whether a competent programmer outside the subdomain can read the sentence without translating it.
- No clipped sentence fragments for effect ("The comparison is on the path alone."). Write the full sentence.
- Keep one idea per sentence and put the point first. Split a sentence when a consequence or explanation competes with its main point. Avoid comma-linked clauses such as ", so ..." when they make the reader carry a claim into its consequence. Avoid piling another claim onto a sentence with ", and". Bad: "The encoder returns the series attributes, so consumers can merge the points, and a replayed batch produces identical rows." Write: "The encoder returns the series attributes."
- Put modifiers beside the words they limit. Write "a subquery that only reads a single view table", not "a subquery that reads one view table alone".
- Prefer natural negation: "doesn’t open an HTTP port" reads more naturally than "opens no HTTP port".
- Name what you refer to. Every "it", "this", and definite noun phrase ("the convention", "the shape") must point at something named in the same or previous sentence, and must point at the same thing each time it recurs. Bad: "declarative rules stamp the convention automatically, custom pipelines produce it with `@expr/emit`, and anything else that can reach your collector produces the same shape" — neither "the convention" nor "it" was ever named, and "anything else that can reach your collector" gestures at a set instead of naming its members. Name the thing once (here, the `noemata.alert.*` attributes) and then repeat that name. When several nouns could be the referent, name the subject again: "If a port is in use, the error message includes the PID and command line of the process using the port." Avoid "the error names its PID". Avoid a "that" which forces the reader to search earlier prose for its subject. Repeat the noun, or remove the sentence when it adds no useful fact. Bad: "Records join that run's trace." Write: "Trace and span IDs for the run's active context."
- A function comment describes the function's result or effect. Read the code to verify that behavior. Include an input constraint when callers need it. Remove stale or unrelated consumer behavior, protocol details, and edge cases. Bad: "Groups metrics by name, so the exporter can merge duplicate points." Write: "Groups metrics by signal name."
- Explain user-visible behavior before internal workflow names. Define terms such as `EmitBatch`, projected table, child instruction, or telemetry task before using them, and omit those names when the behavior can be explained without them.
- Say what actually happens, in the system's own terms. Vague verbs — "stands in", "handles", "takes care of", "flows through" — leave the reader guessing what the code does. Bad: "Native rules may omit it — the runtime's `noemata.workflow.ref` stands in." Write: "Native rules may omit it; the runtime then uses `noemata.workflow.ref` as the name."
- Cut qualifiers that carry no information: "canonical", "automatically", "first-class", "simply", "essentially", "actually", "properly". Bad: "a canonical encoding of its group-by values" — "an encoding of its group-by values" says the same thing.
- A reference entry describes what the field holds and nothing else. Design rationale belongs in the design doc or PR. Bad: "The severity level the instance is at (`warning`, `critical`, …) — a property of the instance, so an escalation is a single event rather than a resolve followed by a fire." Write: "The severity level of the alert event (e.g. `warning`, `critical`)."
- Don't stack nouns or reach for an abstract noun where a concrete one works. Bad: "the projected budget-exhaustion instant (ISO) at the current burn". Write: "the projected ISO timestamp of when the budget will be exhausted".

## Choose useful information

- Rewrite a passage as a unit after deciding what the reader needs. Shorter is
  not always better. Keep exact, meaningful identifiers and domain qualifiers:
  `noemata.frame_id` can be clearer than "frame stamp", and "metric records"
  distinguishes metrics from logs.
- Read the declaration, implementation, and relevant callers before describing
  behavior. Preserve input restrictions, return meanings, and which condition
  governs each action. A capability flag does not describe a runtime check;
  a bound on a sizing calculation does not guarantee the rendered width.
- Operational docs should retain the commands, conditions, and limitations
  needed to act correctly.
- Explain a bug’s problem, impact, concise cause, and fix when those facts are
  available and useful. Keep detailed investigation evidence in the PR. Preserve
  useful author-reported measurements and verification with their original
  scope; lack of evidence in the source code alone is not grounds to delete them.
  Flag uncertainty without claiming you reproduced a result.
- Read the rewritten paragraph or comment in context. Check factual conditions,
  clear references, lost useful detail, and surrounding Markdown structure.
  Avoid adding prose that merely repeats nearby assertions or code.

For worked before/after/why examples, read
[prose-examples.md](prose-examples.md) when rewriting PR prose.
