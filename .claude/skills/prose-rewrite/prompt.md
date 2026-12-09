Review the full pull request represented by this branch. Rewrite prose in the
changed files and the PR description. Read
`.agents/styles/prose.md` and all twelve examples in
`.agents/styles/prose-examples.md` before editing.

Select the information the reader needs, then rewrite each passage as a unit.
Keep precise, useful details. Remove repetition and unrelated consumer or
implementation explanations. A complete explanation may need several sentences.

## Scope and evidence

The final lines of this prompt specify the base ref and draft files.

- Read `git diff <base>...HEAD` and `git log <base>..HEAD`. Inspect every changed
  file, including docs, skills, `AGENTS.md`, `CLAUDE.md`, changesets, JSDoc,
  helper comments, test names, assertion messages, and user-facing strings.
  Preserve strings and fixture values that tests compare as exact data.
- Prose inside authored JSON files is in scope: frame, page, and block titles
  and descriptions, workflow `title`, `description`, and Markdown `guide`, and
  recommendation `title` and `body`. Check each statement against the
  definition it describes and, for pack content, the pack's `frames/README.md`.
  Edit only the string value and keep the JSON valid.
- Read relevant functions, declarations, and callers. Use focused reads to answer
  specific questions; avoid repeatedly printing entire large files. Existing
  prose is material to evaluate, not proof of current behavior.
- Review every supplied PR description draft and edit the draft file in place.
  Keep draft files outside branch commits.
- Leave existing commits unchanged, including their messages. Do not run
  `git rebase`, `git commit --amend`, `git reset`, or any other command that
  replaces an existing commit. Put every change in a new commit on top of
  `HEAD`, so the branch can be pushed without a force push.
- Review surrounding prose in the same affected section when needed for
  coherence. Leave unchanged files alone unless the branch changes their context.
- Preserve useful reported measurements and verification with their original
  scope. Code alone cannot establish a production observation. Flag missing
  evidence; do not silently discard the observation or claim you reproduced it.
  Search the code and available evidence before declaring a claim unsupported.

## Edit and review

- Edit prose in place. Preserve executable behavior, identifiers, code examples,
  commands, paths, links, numbers, and document structure. Examples of rejected
  prose in style guides are intentional; preserve their teaching purpose.
- Describe a function’s result or effect and constraints needed for correct use.
  A field comment describes the field’s meaning. Start user documentation with
  user-visible behavior. For bug summaries, prefer problem, impact, concise
  cause, and fix when those facts are available and useful.
- Keep exact meaningful names and qualifiers. Use natural negation and explicit
  subjects when a pronoun would make the reader reread a sentence. Leave already
  useful wording alone. Keep the surrounding line width and comment style.
- If code and available evidence do not resolve a referent or factual question,
  leave that passage unchanged and report the question.
- Read the final diff and each affected paragraph or comment in the edited file.
  Check each rewritten condition against the relevant branch or return value.
  Check test comments against the actual assertions. Review removed details for
  operational usefulness and retained statements for unsupported generalizations.
  Preserve list markers, headings, comment delimiters, and independent conditions.
- Fix issues found in that review, then finish. Do not write a per-passage decision
  ledger, reasons for unchanged prose, or a duplicate copy of the rewritten files.
- Do not run `pnpm`, tests, installs, formatters, or other validation commands.
  Luna stages only the prose files it edited and commits its changes in one
  concise prose commit. If no file edits are needed, do not create an empty
  commit. Do not push or invoke this skill recursively.

## Report

Give a short summary, the edited file paths, and the new prose commit SHA, or
state that no prose commit was needed. List material
uncertainties with the file, line, and subject: function, field, test, or document
section. When showing a before/after comparison, include the subject and relevant
declaration or nearby code. Do not repeat the full diff in the report.
