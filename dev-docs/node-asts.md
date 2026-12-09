# Node ASTs and the in-memory engine

Status: **plan, 2026-11-27; steps N1 to N5 are built.** The decisions of section 4 are
made. In section 3, "The flat format" describes what step N1 built, "`ast()`", "What a syntax
keeps" and "Who owns a fragment" what step N2 built, "Identity without text" what step N3
built, "The engine interface", "The planner over fragments" and "Kept by the engine" what steps
N4 and N5 built, and "Sharing and plain buffers" the transport. It is step H6 of
[`node-hosts.md`](node-hosts.md) and uses the terms of
[`query-vocabulary.md`](query-vocabulary.md) and
[`document-parsing-nodes.md`](document-parsing-nodes.md).

## 1. Goal

In-memory planning moves from the calling thread to the SQL worker. The SQL worker becomes an
engine with the interface of a database: it receives a statement as the AST of the dialect, plans
it, executes it against the tables it was given, and refuses a statement it cannot run. It can
also render a statement to SQL text and return the text.

The plan serves three purposes:

- **CPU leaves the main thread.** Planning, and the rendering of SQL text for a statement that
  runs in memory, run in the worker.
- **The engine can be replaced.** chDB or DuckDB can later stand behind the same interface, in
  particular once their WASM builds accept an `ArrayBuffer` or a `SharedArrayBuffer`.
- **A statement is recomposed from kept parts.** Every node returns the AST of its subtree with
  `ast()`. A node whose AST is constant for its lifetime keeps it, and a parent composes its AST
  from the ASTs of its children. A statement whose parts are mostly kept costs little to compose,
  also when no instance statement keeps a prepared form of it.

The same engine runs on the main thread when the SQL worker pool is disabled.

Prepared statements, which a worker keeps and a caller invokes with arguments, are a later step.
Measurements follow the first working path; section 6 lists them.

## 2. Where the code is today

- **A compile returns a query node tree, and a render composes its statement AST.** Since step
  N2 the dialect composes the statement AST of a tree for each render (`ClickHouseDialect.ast`)
  and prints it with the fragment printer. A plan does not hold a statement AST. An object tree
  exists only as the parse of the text of one `QuerySyntax`.
- **A lowering with trees kept on nodes existed until #3070.** `from_query_node.ts` held
  `Lowering` and `OpenLowering`, which kept trees with holes for slot operands, and
  `QueryNodeBase.#lowered` kept a tree on a node. #3070 removed them and made the dialect render
  through the printer. `dev-docs/query-node-compilation.md` records the rule that followed: a
  node keeps only values that are constant for its lifetime.
- **The planner reads query nodes on the calling thread.** `planInMemory(root, parameters,
dialect)` reads the compiled node through `NodeRead` and `NodeContext` and returns a
  `PlanCode`. Nothing keeps a plan between executions. The typer runs where the plan executes.
- **A SQL worker task carries a finished plan.** The task holds the operation list, the
  expression records, fragment handles, the parameters and the tables. The worker entry imports
  neither the planner nor the query node classes, and `sql_worker_imports.test.ts` enforces
  that. #3013 reduced the worker's module graph from 712 to 150 modules.
- **A plan is identified by the structure of its statement, and its text is printed on first
  read.** The plan key is the structural hash of the statement AST followed by a digest of the
  values the statement binds, and the plan ID is derived from the hash without the values
  ("Identity without text"). Statements that differ only in a literal slot value therefore share
  a plan ID and print different text. The SQL text of a plan is printed when it is first read
  (`EnginePlan.text`, `planSQL`).
- **Routing is decided per execution.** `tryInMemoryQuery` sends a statement without inline
  tables to the database without planning. A planner refusal, a missing inline table and a typer
  refusal in the worker all end in `engine.query` with the text rendered at plan time. The
  planner coverage baseline is 10,012 observed statements, of which 178 are refused; 167 of the
  refusals reference database tables.
- **Inline execution is a second path.** With the pool disabled, `runInline` calls
  `runInMemoryStatement` directly. It skips the codec, the arena and the buffer scope, and it
  types through the fragment programs kept on the calling thread's nodes.
- **The SQL worker pool is disabled by default.** The shared arena exists only with the pool
  enabled. `SharedArena` and its reader construct a `SharedArrayBuffer` and use `Atomics`; they
  have no mode for a plain `ArrayBuffer`.
- **A prototype exists.** The local branch `claude/r4-ast-shared-buffers` (2026-11-21, not for
  merge) holds a lowering from query nodes to the ClickHouse AST that follows the printer handler
  by handler, a flat encoding of AST trees in `Int32` words with a reference to a fragment of
  another buffer, and a planner for a projection with a filter that reads the buffer.

## 3. Model

### Terms

- **Dialect AST.** The syntax tree of the store's dialect. For ClickHouse its node shapes are
  those of `packages/clickhouse-sql/src/shared/ast.ts`: 73 shapes in all.
- **Fragment.** The flat encoding of one subtree of a dialect AST in one chunk of a region. A
  field of a fragment holds a value, a record of the same fragment, or a reference to another
  fragment.
- **Region.** A list of chunks that hold fragments, with one owner that frees it. A chunk is a
  `SharedArrayBuffer` where the process can share memory and an `ArrayBuffer` elsewhere.
- **Statement AST.** The root fragment of a statement with the regions it references, the
  values of its parameter list, and the names of the positions that parsed text names
  (`StatementAST`). It is the unit that the engine receives.
- **In-memory engine.** The object that plans, executes, refuses and renders statement ASTs. It
  runs in a SQL worker or on the calling thread.

### The flat format

Step N1 built the format. The parts that hold no ClickHouse knowledge are in
`packages/sql/src/shared/ast/`: the words (`ast_words.ts`), `ASTRegion`, `ASTFragment`,
`ASTWriter`, `ASTReader` and `StatementAST`. The ClickHouse parts are in
`packages/clickhouse-sql`: the tag table (`artifacts/ast_tags.ts`), the encoder and decoder of
object trees (`ast_encode.ts`), the flags (`ast_flags.ts`) and the printer (`print_ast.ts`).

| Part              | Encoding                                                                                                                                                                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chunk             | `Int32` words. Word 0 is the generation, word 1 the words in use, word 2 the number of strings. String bodies and fragments follow in the order they were written. The string directory grows from the end of the chunk downward, one word for each string.                                     |
| Offset, string ID | A word of the region: the chunk index above bit 16 and the word or the string index of the chunk below. A chunk larger than 2^16 words takes several chunk indexes.                                                                                                                             |
| Fragment          | Seven header words (length, flags, four hash words, the root's value word), then its items. A fragment and the strings it names are in one chunk.                                                                                                                                               |
| Record            | `[tag \| mask << 8, field words]`: one bit of the mask and one word for each field that the record holds, in field order. A shape has at most 24 fields.                                                                                                                                        |
| List              | `[length << 8, element words]`, with the tag 0.                                                                                                                                                                                                                                                 |
| Value word        | A kind in the low three bits and a payload above: absent (the word 0), record, list, string, boolean, integer, hole.                                                                                                                                                                            |
| Tags              | 1 parameter, 2 reference, 3 composition and 4 mark belong to the format. The tags from 8 are the dialect's: `scripts/generate_ast_tags.ts` derives them, with the field indexes of every shape, from the types in `ast.ts`, and `ast_tags.test.ts` fails when the table and the types disagree. |
| String            | Its length and its UTF-16 code units, stored once in each chunk that names it.                                                                                                                                                                                                                  |
| Reference         | A record with the ID of the target's region and the target's offset, then five words that are no value words: the generation of the target's chunk when the record was written, and the four words of the target's hash.                                                                        |
| Hole              | A value word with the slot index of the template whose prepared body holds it.                                                                                                                                                                                                                  |
| Composition       | A record with a reference to a body and one list: the arguments by slot index, or pairs of a parameter name and what the name reads as in this use, which is a position or another name.                                                                                                        |
| Mark              | A record with an index and a value. A reader reads the record as its value and reports the index, which the composer of a statement uses to mark a nested query level.                                                                                                                          |
| Parameter         | A record with a position in the statement's parameter list, an optional declared type text, a flag for a number whose literal text had a fraction or an exponent, and a flag for a value that prints as a literal.                                                                              |

- **Spans are not kept.** The planner and the printer do not read them. `to_query_node.ts` is
  the one reader of spans, and it reads the parser's object tree.
- **Strings are stored per chunk.** A chunk then depends on no other chunk for its strings, so
  it can be freed, copied to a worker or read from its bytes alone. A string that several
  chunks name is stored in each of them.
- **A writer builds a fragment as a draft and copies it into the region when it is finished.**
  The draft is in a module buffer that holds a stack of drafts, as the buffer of `key_text.ts`
  holds a stack of texts. The copy places the fragment in one chunk whatever its size, and a
  reader never sees an unfinished fragment.
- **The writer rejects a value that the format cannot store** with `ASTCapacityError`: a number
  that is no unsigned integer below 2^29, a tag above 255 or a tag of the format's own layouts,
  a field that the record's mask does not hold, and an element outside its list.
- **The hash is structural and computed at the copy.** The hash of a record or a list is the
  MurmurHash3 x86_128 hash, the function behind the keys of query nodes, of its first word and
  of each value it holds: a string by its content, and a record, a list or a referenced
  fragment by its hash. The hash of a fragment is the hash of its root. Equal structures have
  equal hashes in every region and process, whether a subtree is written in the fragment or
  referenced, and in whatever order the items were written. The generation in a reference
  record is not hashed.
- **Each fragment has a flags word** that covers its records and the fragments it references:
  parameter and hole from the format, and aggregate call, window and subquery from the
  ClickHouse encoder. The parameter flag has one meaning: the fragment holds a parameter
  record, a named parameter of parsed text (`param`, or `query_parameter` in a name), whether
  or not a composition gives the name a position, or text that was not parsed and holds a
  brace. A composition takes its body's flags without the hole flag.
- **The reader takes and returns integers.** A position is a region index, an offset and an
  environment index. `resolve` follows holes, references, compositions and marks. A hole reads
  its argument in the environment outside the composition that holds the argument, and an
  absent argument reads as an absent value. `resolveAt` resolves the word at an offset and
  leaves the offset of the word that holds the value in `position`; for this read a hole that
  no composition fills is a value, so a planner reads a prepared body outside every
  composition and treats its holes as leaves. `fieldPosition` gives the offset of a field's
  word.
- **A composition has one environment for each environment it is read in.** `enter` returns
  the same index for the same record and outer environment in whatever order compositions
  are entered, so a consumer compares two environments as integers.
- **A hole in a list is always spliced:** a list argument contributes its elements.
  `grouping_sets` is the one list of lists, so a hole cannot stand for one of its sets. The
  mapping of step N2 writes each set as a list in the fragment of the statement.
- **A stale read is an error.** An `ASTFragment` records the generation of its chunk.
  `reader.root(fragment)` and the writer's `reference`, `composition` and `binding` throw
  `ASTStaleFragmentError` when the chunk was freed since. `follow` compares the generation in
  the reference record with the generation of the target's chunk, which also detects a
  holder's copy that is older or newer than the fragment that references it. A read of a
  disposed region throws `ASTRegionDisposedError`.
- **The printer reads every root kind of the tag table**: a node, a sort, a `WITH` entry, a
  named window, a grouping element and a name. A record whose tag has no meaning in its
  position is an `UnknownASTTagError`, and a required field that is absent is an
  `AbsentASTFieldError`. The tag switches are exhaustive over the families of the tag table,
  so a new node kind fails the type check until the printer prints it. The module graph of
  the printer holds no function catalog.
- **The printer's `placeholders` list every `{name:Type}` of the text**, a query parameter in a
  part of a name included. `bindStatement` reads the list in place of a scan of the text and
  substitutes `Identifier` placeholders from it, so the list must equal what a scan finds.
- **Three fields exist for composed statements and are not set by the parser.** `chained` on
  an `and` or `or` operator call and on a set operation says that the composer wrote it for a
  node: the printer then prints a first operand of the same kind as part of the chain, where a
  parsed `(a AND b) AND c` keeps its parentheses. `names_subqueries` on a join says that the
  printer names each derived operand without an alias `__subquery_N`, from the correlation
  names of both operands. The fragment holds nested calls and no generated alias, so it does
  not depend on which operands are references or on the aliases written before it.
- **A `raw` record carries the placeholders of its text**: the name, the type and the offsets
  of each, written once by `writeRaw` (`ast_encode.ts`), which the encoder and the composer
  call. An absent field means that the text holds no brace, and an empty list that a scan of
  the text found no placeholder although it holds a brace. The printer marks, renames and
  binds placeholders from the list and loads no lexer.
- **A chunk counts its live fragments.** `ASTRegion.drop` counts a fragment that its owner no
  longer keeps and reports when the chunk holds none; the owner then frees the chunk.
- **The writes of a string are ordered for a reader of a shared chunk**: the body is complete
  before its directory word is stored, the string count includes it after that, and a free
  clears the directory before it changes the generation. A reader caches a decoded string only
  when the generation and the directory word are unchanged around the decode.
- **Kept values that the format adds.** A chunk keeps a cache of its strings by string index,
  which is emptied when the chunk's generation changes, and, while the region writes into the
  chunk, the index of each string by text. A region counts its frees. A fragment handle keeps
  the generation of its chunk at the time the handle was made. A reader keeps, for as long as
  it lives, which is one read of a statement: the list of the compositions it entered, one
  frame for each pair of a composition record and the environment it was read in; an index of
  that list by record and environment, which is an integer table with one entry per frame;
  and the region index of the region ID it resolved last.

### `ast()`

Every query node has `ast(renderer, options)`, which returns the statement AST of its subtree.
The node delegates to the dialect (`SQLDialect.ast`), because only the dialect package knows the
tree's shapes; `packages/sql` treats a fragment as an opaque handle. The options name the region
that takes the statement's own fragment and the interning table whose chain stores the tree's
interned nodes. The result is a `ComposedStatement`: the `StatementAST` (root, every region it
references, parameter values, names), the nested levels by mark index, the tables it reads
(`ComposedStatement.tables`), and `Symbol.dispose`. The composer records the tables while it
composes: the identifiers and table function tables of the relations, the tables of each text
leaf, and the list that each referenced kept fragment carries, without the names that the CTEs
of the selects around them bind. The fragment of a closed node and of a template's prepared
body holds the list of its own composition (`ASTFragment.readTables`), so a statement that
references it adds the list without reading the node, and `EnginePlan.tables` reads
the list of the composition instead of walking the compiled tree.
`ClickHouseDialect.render` composes a statement in a scratch region, prints it and disposes it.
A scratch region (`scratch_region.ts`) serves one print at a time per nesting depth, is reset
when the print returns, and keeps at most 256 KiB of buffers for the next print; a statement
that needs more allocates the rest for its print. When a composition has to compose a second
time, because a placeholder without a value has the name of a position, it resets a region
that held nothing else first, so the region holds one statement.

The ClickHouse mapping is `ASTComposer` (`ast_compose.ts`) with one handler per node kind in
`ast_compose_expressions.ts` and `ast_compose_statements.ts`. Every node kind has a fragment
form. A statement holds four kinds of parts:

- **A text leaf used whole is a fragment of its own in every build**: the fragment that its
  `QuerySyntax` keeps, or the same encoding written into the region of the statement when no
  table keeps one. The fragment is the encoding of the parse, or a `raw` record for text that
  does not parse. The statement references it through a binding record when names must be
  given: a name with a value on the leaf reads a position, and a name that the level scope of
  the context renames reads its new name. The composer writes no copy of a leaf with the names
  applied. One leaf used in two levels is two bindings over one fragment.
- **A closed interned node references its kept fragment.** The composer writes the fragment
  into the region of the statement, and the table that stores the node copies it into its
  kept region (`ASTWriter.copy`) when the node keeps it, so a kept region holds no fragment
  without an owner. The fragment holds the node's closed subtree; text leaves below are
  references. The kinds that keep a fragment are the expression kinds whose parent needs only
  their value (calls, operators, `CASE`, casts, subscripts, rows, `LIKE`, `IN`, `BETWEEN`,
  `IS NULL`, scalar subqueries) and selects and set operations in the statement position. A
  closed node whose fragment holds a named parameter is written into the statement under a
  level scope that renames names, so the bindings are around its leaves in every build. A
  node keeps no fragment, and is not composed for keeping again, when a value below it took
  a position or its fragment holds a placeholder with the name of a position.
- **An invocation or a macro is a composition over the kept fragment of its template's
  prepared body**, which holds a hole for each slot, in an expression, a select item and a
  statement position. The arguments are composed in the caller's context, in slot order. A
  hole stands for an expression, one select item, the elements of a list of select items, of
  expressions, of sorts or of `GROUP BY` items (spliced into the list), a relation, a statement,
  a name such as an alias, the `rows` record of a `LIMIT`, or the `GROUP BY` of a clause; the
  kept body records the position of each hole (`KeptBodyAST.kinds`). An optional field whose
  value is a slot holds the slot's hole, and the argument of a use that binds the slot no value
  is absent, which the printer and the statement reader read as the absent field. The argument
  of a list hole is absent for an empty list, and a field whose list is one list slot holds the
  hole itself, so an empty `ORDER BY` or `PARTITION BY` reads as absent. The list positions with
  holes are call and aggregate arguments, aggregate parameters, `coalesce`, tuples, `IN` value
  lists, `ORDER BY`, `GROUP BY` items and window partitions and orders; `WITH` entries, named
  windows, grouping sets, the elements of a rollup or a cube and table function arguments have
  none. A use whose value composes into another record of the body composes inline: a
  `GROUP BY` whose sole element is grouping sets, a rollup, a cube or grouping text, and an
  `ORDER BY` whose sole sort is `ALL`. A literal argument of a literal slot that a body
  composer writes is fixed in the body, so it is a literal record of the body and takes no
  position. `QueryTemplate.compose` writes an invocation of the sub-template into the parent's
  body, so the parent's body composes over the sub-template's body, except for a sub-template
  whose body holds a level with a context, which is substituted, because `TemplateLevels` reads
  the levels of a template from its own body. A value that the body fixes, a value of a text
  leaf or of a `param` node, is a hole after the template's slots, whose argument each use gives
  a position of its statement: a parameter record, or the integer that a binding of a leaf's name
  reads (`KeptBodyAST.values`). A value of text that the lexer cannot read keeps its `qpN` name in
  the text and composes inline. A literal argument of a `number`,
  `string` or `bool` slot in an expression position is a parameter record of the composing
  fragment that prints as a literal: the value takes a position and the record holds no
  value. An invocation or a macro with an expression body composes this way at the root of a
  render too. A template composes this way or inline in every statement: the composer writes
  the body once with holes, and records on the template that it composes inline when a record
  of the body depends on the value of a slot, a slot is in a position without a hole (a list
  that holds only list slots, which a use can leave empty, a join operand, an aliased relation),
  or the body holds a value of text that the lexer cannot read or a placeholder with the name of
  a position. A body that no table can keep is written as its
  own fragment into the statement's region.
- **A level context has no hole.** A context marks a nested level for one statement and can
  rename the placeholders below the level; it is no record. A body is written outside every
  level scope that a context slot brings, and a level whose context is in the body is written
  with it. A use composes inline when its statement marks levels and the body holds a level
  with a context or stands outside an expression position, or when a context slot's value
  renames names. A level template of `TemplateLevels` gives each nested level position a
  template of its own (`QueryTemplate.levelPart`), so a compiled level composes over the
  fragment of its level's body. A statement template's body is kept by the table of the
  statements that read it (a statement template can be built for one query), an expression
  template's by the process table.
- **Everything else is written into the statement's fragment**: uncached nodes, open nodes,
  identifiers and literals, relations, select items, the sites that write a part of a leaf's
  tree, and text that the lexer cannot read.

The text of a statement does not depend on which parts are kept. A tree built uncached, built
interned before any fragment is kept, with fragments kept, and after a release dropped them
prints the same SQL, placeholders, parameters and levels; `kept_fragments.test.ts` asserts it.
The folding of `and`/`or` chains and of set operations and the generated join aliases are in
the printer for this reason.

The structural hash of a statement is equal across these builds as well. A reference hashes
as the fragment it references, a whole text leaf is a fragment in every build, and names are
given by a binding record in every build. `statement_hash_builds.test.ts` builds 320
generated statements from uncached nodes, from interned nodes and after a release, with and
without marked levels, and compares the hashes and the printed text. The hash covers the
records of the statement, the names of its placeholders and the positions of its values. It
does not cover the values of the parameter list, so statements that differ in a bound value
or in a literal slot value have one hash.

A parameter record holds a position in the parameter list of the statement that the fragment
is composed for, and carries no name. The printer assigns names (`qpN`) from positions when it
prints, so equal values take two positions and two names. The SQL text of a statement and
every plan ID therefore changed once. The fleet recordings are not recorded again yet.

A parameter record with the `literal` flag (`ASTWriter.literalParameter`) is the value of a
literal slot in an expression position (`ASTComposer.literalSlotArgument`): a slot of kind
`number`, `string` or `bool` whose value reads as a literal of that kind. A composition
argument, a slot that an inline composition reads and a slot of a root invocation follow this
one rule; in a prepared body the value is fixed for every use of the body, so the composer of
the body writes it as a literal record. A closed node above such a value keeps no fragment. The text of a plan's statement
(`QueryRenderer.print`, `printASTText`) prints the record as the placeholder of its position
with its declared type, as it prints every other parameter record, so the text does not
depend on the values of the parameter list. The ClickHouse driver substitutes the value when
it sends the statement (`bindStatement`): the text of a number as it was written, a string
through `escapeStringLiteral`, and `true` or `false`, so the database types the value as the
literal. A rendering (`render`) writes the value into the text as a literal: the text of a
number, a string through `quoteString`, and `true` or `false`, with no placeholder and no
entry in the printed parameters; its position stays taken, so the `qpN` names of a statement
can skip numbers. Statements that differ in such a value have one structure and one hash, so
they share a statement key, a plan ID and the text of a plan, and have different plan keys
through the digest of their values. A
reader of the record sees the position, the declared type (`Float64`, `String` or `Bool`),
the `float` flag and the `literal` flag. A rendering throws `ASTLiteralValueError` when the
statement holds no value that prints at the position, so a statement with such a record
cannot be rendered without its parameter list. A literal that does not bind as a value (a
negative number, `NULL`, a literal of another kind than the slot) is a literal record.

A `{name:Type}` parameter of parsed text keeps its name in a `param` record. A composition can
bind the name to a position or rename it; a rename continues lookup in outer compositions
under the new name. `QueryRenderer.ast` binds each free name to a root position, so the printer
prints every free parameter as `qpN`. Composers list free names on kept nodes, template bodies,
and text leaves (`ASTFragment.placeholders`) without reading the referenced fragments. Text
that the lexer cannot read uses `text` holes to retain names for database binding. `render()`
keeps free names as written. If a free name matches a position name, the composer reserves that
position (`AST_FLAG_POSITION_NAME`).

### What a syntax keeps

A `QuerySyntax` keeps no object tree. Per dialect it keeps the fragment of its parse, its
reading (the reduction of the text to query nodes, or the failure of the parse), its facts and
its placeholders. `parseSyntax` in `syntax_trees.ts` is the one place that parses the text of a
syntax: it encodes the parser's tree into the kept region of the syntax's table, keeps the
fragment on the syntax, and hands the tree to the reader that asked, which drops it. A text
that does not parse keeps the failure as its reading and no fragment. The composer keeps a
`raw` record of the text as the fragment of a syntax that a table stores when it composes the
leaf (`ASTComposer.rawLeaf`).

A syntax that no interning table stores, or whose table is disposed or released it, keeps the
fragment of its one parse on the syntax instance (`QuerySyntax.instanceAST`). The fragment is
in a detached region (`ASTRegion.detached`): the region has the ID `0`, no `StatementAST`
lists it, its one chunk is sized to the fragment, and it registers with no table. The fragment
is collected with the syntax. A syntax whose table fragment a release dropped parses again at
its next read and keeps that fragment on the instance. `readSyntaxFragment` returns the
fragment for the composer and `column_selection.ts`. No reference record names a fragment of a
detached region: for a leaf used whole the composer copies the fragment into the region of the
statement (`ASTWriter.copy`) and binds names around the copy, so the hash of the statement is
the hash of a build in which a table keeps the fragment.

Readers of the fragment decode nothing:

- the composer, per render: the form of a leaf, and a copy of the records of a part of a leaf
  with the leaf's values and the scope's renames applied;
- `column_selection.ts`, per plan: the `columns` record;
- `canonical_rules.ts`, per compile: a leaf without values whose table keeps its fragment takes
  the reduction from the reading and prints the kept fragment when it stays text.

`readSyntaxTree` decodes an object tree from the kept fragment with `decodeAST`. A decoded tree
has no spans, and each call returns its own tree. These readers decode:

| Reader                                                                     | Runs                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The reading (`readClickHouseSyntax`)                                       | Once per syntax; a decode only when a render or the facts read the syntax first |
| The facts (`syntaxFacts` in `dialect.ts`)                                  | Once per syntax; a decode only when another reader parsed the syntax first      |
| `ClickHouseDialect.parseSyntax` and `parsedExpression`, with values        | Per compile of a leaf with values: one decode and one reduction with the values |
| `parseStatement` with values and without levels                            | Per call                                                                        |
| `canonical_rules.ts` for a leaf with values or without a table fragment    | Per compile                                                                     |
| `rollup_measure_plan.ts` in `packages/clickhouse`, which calls `transform` | Once per aggregate measure per resource plan                                    |

The reading and the facts are computed lazily and not at the one parse. In the unit suites of
`packages/frames` the reading does the one parse of 99 of 100 interned syntaxes (12,229 of
12,383), so it reduces the parser's tree, and the facts of 1 in 100 are read (127), so
computing facts at every parse would cost more walks than the decodes it saves.

The reduction to query nodes (`to_query_node.ts`) reads an object tree, which is why a
reduction with values decodes. `parseStatement` with level contexts parses the text at each
call: a level is found by the offset of its query, and the fragment holds no spans.
`session_dependence.ts` and `nondeterministic_functions.ts` read uncached text and parse it at
each call. `traverse.ts` (`walk`, `forEachChild`, `transform`) serves the readers that hold a
parsed or a decoded tree: `facts.ts`, `expression_references.ts`, `text_syntax.ts` and the
rollup code.

### Who owns a fragment

| Fragment of                                   | Region owner                      | Freed when                             |
| --------------------------------------------- | --------------------------------- | -------------------------------------- |
| An interned node or syntax of a store         | The store's `QueryInterningTable` | The release of step H5 drops the entry |
| A module constant or a template of a module   | The process table                 | Never                                  |
| An uncached node that a run or a render built | The run's or the render's region  | The run or the render ends             |

The kept region of the process table is never freed. It grows with the number of distinct
nodes, syntaxes and templates that the process table stores, which are constants of modules:
one body fragment for each template that keeps its body there. A template that code builds for
one query holds a node of a store or is derived, and keeps its body in that store's table or
in no table.

`astRegionBytes` counts chunk buffers of regions created by `ASTRegion.create`, separating kept
regions from run and render regions. The server's SQL arena subtracts their total from
`shared_memory.budget_mb` through `sqlArenaOutsideBytes`. Adopted views and detached regions do
not count. `reset` removes bytes when it trims chunks; disposal removes the remaining bytes.
`QueryInterningTable` disposes its region when the table is disposed. `ExecutionRegions` disposes
free regions when its DB engine is disposed and disposes later releases immediately. If an owner
drops a region without disposal, garbage collection removes its bytes from the count. Scratch
regions and the process table's kept region remain allocated for the realm's lifetime.

A kept fragment is a private field of its owner: `QueryNodeBase`, `QuerySyntax` and
`QueryTemplate` each hold one fragment with the name of its dialect, a released state, and for
a template the state that it composes inline. A fragment references only fragments of its own
table and of the tables above it. A render that names a table of another chain writes the node
into the statement.

A compile carries its store's table to every render: `CompiledQuery.interning` is the table of
the builders that the compile used, and `compiledRendering` and `compiledPlan` pass it in
`QueryRenderOptions.interning`. A statement that code builds without a store composes against
the process table.

The release rule, which settles decision A9:

- `QueryInterningTable.release(mark)` clears the kept fragment of each entry it drops and of
  each listed template that the mark did not visit, and counts each as dropped in its chunk.
  A node that is still referenced composes into the statement that reads it.
- A chunk whose fragments are all dropped is handed to `ASTChunkRelease`. It frees the chunk
  when every statement AST that was open at the release has been closed, and at once when
  none is open.
- A `ComposedStatement` counts as open on each table other than the process table whose kept
  region it references, from the first reference until it is disposed. Opening and closing
  each change one counter of the table; no lease per node or fragment exists.
- An open statement holds every chunk that a release lists after the statement opened, of its
  own release and of every later one, because releases free in order. A statement that its
  composer never disposes therefore holds those chunks for as long as the table lives.
  Nothing detects such a statement: there is no finalization registry and no threshold.
  `QueryInterningTable.openStatements` is the count, and the fleet benchmark records it after
  each occurrence, where it is 0.
- A statement that is read after its chunk was freed throws `ASTStaleFragmentError`.
- `FrameStore.dispose()` disposes the table that the store created, which disposes its kept
  region. The disposal does not wait for an open statement: a read of a statement of a
  disposed table throws `ASTRegionDisposedError`.

This rule covers the plans of mounted pages and of running occurrences, which `node-hosts.md`
lists as the holders that step H6 must cover: a plan holds a query node tree and composes a
statement for each render, so a plan that outlives a release or its store renders the same
text from the nodes it holds.

### The engine interface

```ts
interface InMemoryEngineStatement<Settings> {
  readonly ast: StatementAST;
  /** The query settings the dialect resolved for the statement. */
  readonly settings: Settings;
}

interface InMemoryEngine<Settings> {
  /** Plans `statement` over `tables`; `run` returns the table or the refusal. */
  execute(
    statement: InMemoryEngineStatement<Settings>,
    tables: ReadonlyMap<string, Table>,
    options: { signal: AbortSignal; lifetime: DisposableStack | null },
  ): InMemoryExecution;
  /** Renders `statement` to the SQL text of the dialect, with its parameter record. */
  render(
    statement: StatementAST,
    options: { pretty: boolean; signal: AbortSignal },
  ): PrintedStatement | Promise<PrintedStatement>;
}
```

Step N4 built the interface and `CallingThreadInMemoryEngine` in
`packages/frames/src/shared/db/in_memory_engine.ts`. Step N5 built the engine over the
`executeStatement` task of a worker pool (`registerStatementTasks`,
`create_statement_executor.ts`).

- **A DB engine runs its in-memory work on an `InMemoryRuntime`**: statements on `engine`, and
  the plans that their builder bound on `executor`. Without a runtime a DB engine creates both
  on the calling thread. A pool owner calls `createClickHouseInMemoryRuntime` once for its
  manager, which registers the statement tasks and returns the runtime over the pool. The
  server, the browser and the soak and fleet benchmarks each create one.
- **An execution composes its statement with `QueryRenderer.ast`** in a region of the DB
  engine's `ExecutionRegions` (`tryInMemoryQuery`). It keeps the composed statement open and
  holds the region until it has its result, and then closes the statement and releases the
  region, which resets it. The statement is composed against the interning table that the plan
  carries from its compile (`CompiledQuery.interning`), so it references the fragments that
  the table of a store keeps, and the kept region of that table reaches the engine. A plan
  with a lifetime composes that statement once, for its identity and for its executions
  ("Identity without text").
- `execute` returns the existing `InMemoryExecution` (`{ mode, run() }`). `run` returns a table,
  or `{ refused }` with the planner's or the executor's reason, or a promise of either. An
  execution on the calling thread therefore stays synchronous. `lifetime` takes the memory an
  execution retains for later executions, as it does for `InMemoryExecutor`.
- A statement carries the settings object that the dialect resolved for it. ClickHouse keeps one
  `ClickHouseEngineSettings` object for each distinct combination of settings
  (`clickHouseEngineSettings`). A combination that the planner does not model is refused by the
  caller before the engine is asked (`query_settings`).
- A dialect supplies one entry to the engine and to the worker (`StatementASTDialect`): the
  printer, the planner's reading of a statement AST under a settings object, the fingerprint of
  the format and of the dialect's tag table, the key that carries a settings object to another
  thread, and the settings object of a key. For ClickHouse the entry is
  `CLICKHOUSE_STATEMENT_AST`, with `printAST` and `ClickHouseStatementReader`.
- The engine's planner reads fragments and produces the `PlanCode` that the existing typer and
  executor run. The typer, the kernels and the table codec do not change.
- One implementation runs in the worker and on the calling thread (`runEngineStatement`). On
  the calling thread it reads the same regions and takes tables by reference. It is the only
  planner: the planner over `NodeRead` and `runInline` for statements are removed.
- **Where a statement runs is decided before it is planned**, from its tables. The cells of an
  execution are the sum of rows times columns over every table it was given. With fewer cells
  than `inlineBelowCells`, or with the pool disabled, the calling thread plans and runs the
  statement. Otherwise a worker plans and runs it. The count is an upper bound of the cells
  that the plan reads, because the caller knows neither the columns nor the rows that the plan
  prunes. Known cost: a statement that projects a few columns of a large table goes to a
  worker, where the rule over the plan (`inMemoryPlanCells`) ran it on the calling thread. Step
  N6 measures whether such statements need a shortcut.
- **An execute task carries every table of the execution**, because the plan that names its
  inputs is made in the worker. The settings travel as their key. The answer is the table, the
  refusal of the planner or the typer, or an
  AST error ("Sharing and plain buffers"). Known cost: a statement that a worker's planner or
  typer refuses costs a task that carries every table. Before step N4 the calling thread
  planned the statement, and a refusal paid no transfer. A statement that reads a table
  without an inline input costs no task: the calling thread refuses it before it composes.
- `executeSQL` runs bound plans only. A plan that its builder bound travels as a finished plan
  in an `executeSQL` task. The statement form of `executeSQL` and its fragment handles are
  removed.
- **A region reports its own disposal.** `ASTRegion.onDispose(listener)` calls the listener
  once when the region is disposed, after its chunks are freed, and returns the subscription.
  The engine on the calling thread subscribes to each kept region the first time a statement
  names it (`FragmentPrograms.follow`) and drops the region's programs in the listener. The
  sender of a pool subscribes to each kept region that it sent to a worker; its listener posts
  a `disposeRegions` control to each worker that holds the region. The worker drops its view
  and fragment programs when it runs the control ("Sharing and plain buffers"). Each holder
  receives the disposal without waiting for another statement,
  and no owner of a store, a table or a region tells an engine: a store is disposed with
  `FrameStore.dispose` alone.
- **A holder that ends removes its listeners,** so a region that outlives it does not keep it
  reachable. The process table's region is never disposed, so this is the only release of
  what an engine keeps for it.
  - The runtime of a pool ends with the pool: `createClickHouseInMemoryRuntime` takes the
    signal that ends the manager, and its abort disposes the sender and the calling-thread
    engine of each engine of the factory.
  - A DB engine without an `inMemory` runtime creates a `CallingThreadInMemoryEngine` and
    disposes it when the DB engine is disposed (`OwnedDBEngine`). The disposal is wired where
    the creator has an end: `close` of `createClickHouseDBEngineForConnection` (the CLI), the
    disposal of the workflow scheduler, the request of a server command and of a deployment
    check (`openUserEngine`), and the frames integration context. The planning worker's
    engine lasts as long as its realm. `createMockDBEngine` and the benchmark workloads do
    not dispose their engines.
- The calling thread sends a statement to the engine when it has at least one inline table and
  every table that the statement references has an inline input. The plan holds the referenced
  tables (`EnginePlan.tables`): the first execution reads them from the compiled tree
  (`referencedTables`), and later executions compare the held names with their inline tables
  without a walk over query nodes. A statement that reads another table is refused as
  `not_external_table` before the engine receives it. The engine refuses what it cannot plan
  or type, and it keeps its own check of the plan's inputs. After a refusal the statement goes
  to the database.
- **A statement that the engine cannot read is not an accepted plan.** `run` throws an AST
  error on the calling thread and rejects with it from a worker (`isASTError` in
  `ast_error_codec.ts`). `tryInMemoryQuery` rethrows it without the `accepted` outcome, the
  `in_memory` plan count, the observer call or the bound statement. Any other error of `run`
  follows an accepted plan and is recorded as one.
- A statement for the database is rendered by the engine too, so one printer exists: the
  printer over fragments. `printQueryNodeToSQL` is removed.

### The planner over fragments

The planner core is in `packages/sql/src/shared/engine/` and holds no knowledge of a dialect's
records. It reads a statement through `StatementReader`, which a dialect implements over its
fragments, and emits the untyped plan of `packages/sql/src/shared/plan/`.

- **A record is addressed by a cursor**, one number that packs a region index, the region
  offset of the word that holds the value, and a composition environment (`cursor.ts`; a part
  above its limit throws `CursorRangeError`). `ASTCursors` reads a cursor through holes,
  references, compositions and marks, and gives one environment to a composition however often
  the planner enters it.
- **The reader answers in forms, not in shapes.** The core asks what a query, a relation, a
  select item or an expression is (`QueryForm`, `RelationForm`, `ItemForm`, `ExpressionForm`),
  and the dialect lowers an operation to executor operations with operands that the core plans
  (`lower`, `aggregate`). `ClickHouseStatementReader`, `ClickHouseSyntax` and
  `clickhouse_lowering.ts` hold the ClickHouse reading.
- **A macro is recognized by the shape of its expansion.** A fragment holds `sha256_hex`,
  `iso_timestamp` and `encode_route_segment` as their expansions. `clickhouse_macro_shapes.ts`
  describes each expansion once (`MacroShape`). `expand_macro.ts` builds the expansion from the
  description (`macro_shape_expansion.ts`), and the planner recognizes an expansion when its
  calls and literals lie in one fragment.
- **A parameter is a position.** The core reads the position and the declared type of a
  parameter. The ClickHouse reader resolves the name of a `param` record through the bindings
  of the compositions around it, the binding at the root included.

### Kept by the engine

An engine keeps one cache, `FragmentPrograms`: the program of each operation record of a kept
fragment that a planning read, with the typed code that the program caches for up to 16
combinations of argument types and rule settings, and the plans of each statement whose root
fragment lies in a kept region (`KeptStatementPlans`, "Kept statement plans").

- **Owner.** The engine: `CallingThreadInMemoryEngine` on the calling thread, and one
  `StatementWorkerEngine` in each worker. The cache holds the programs of a region by the
  region ID.
- **Key.** The index of the chunk and the position in the region of the word that holds the
  record: a field word, an element word or the root word of a fragment. One word holds one
  record. A program is valid for one generation of its chunk and for one expression lowering
  of the dialect (for ClickHouse, one reading of `transform_null_in`), and is planned again for
  another.
- **Validity.** A planning records the generation that the statement names for each chunk it
  enters: the handle of the root holds it, and a reference record holds it. A program is filed
  under that generation, and only when the chunk still has it after the program was planned. A
  worker reads a shared region in place, so the owner can free and reuse a chunk during a
  planning. A program that was planned then serves that planning and is not kept.
- **Release.** The next read of a record of a chunk index drops the programs of that index when
  the chunk's generation changed, which is how a region reports that it freed the chunk. The
  free drops them too: on the calling thread by the engine's subscription to the region's frees
  (`ASTRegion.onFree`), and in a worker by `FragmentPrograms.freeChunk` when the worker runs the
  `freeChunks` control that names the chunk. The programs of a region are dropped when the
  region is disposed: on the calling thread by the listener of the engine's subscription to
  the region (`FragmentPrograms.follow`, `ASTRegion.onDispose`), and in a worker by
  `FragmentPrograms.release` when a task tells the worker's holder to drop the view
  (`ASTRegionHolder.disposed`). The disposal of the engine drops every program and removes
  its subscriptions.
- **Bound.** None beyond the operation records that plannings read and the roots of the kept
  statements that the engine ran.

Only a region whose fragments outlive a statement (`kept`) has programs in the cache. A record of
a run's region gets a program for one planning. The engine reads "the generation of chunk `c` of
region `r`" in one way wherever it runs: from the region object on the calling thread, from the
shared buffer in a worker that shares memory, and in a worker with plain buffers from its copy,
whose generation words a region sync sets.

A kept program holds the operations of its record and the records of its leaves: names,
constants, parameters, aggregate and window calls, holes and references. A use plans each leaf
in its own environment and scope. A program is kept only when every word that its lowering reads
through a hole, a reference or a composition is a leaf. A record whose lowering reads such a
word in another way, for example as the argument list of a call or as the count of an interval,
keeps no program and is planned for each planning. A use whose hole binds a list, an absent
value or an interval literal plans the record without the kept program, because such a value
changes the operation around it.

#### Kept statement plans

A kept statement has a root fragment in a kept region (`KeptStatement.root`), and each
execution supplies its parameter values. The engine stores that statement's plannings under its
root in `FragmentPrograms`. The plannings share the root chunk's ownership and lifetime with
its fragment programs. A statement whose root lies in a run's region, such as a composition of
a compiled plan, keeps no planning and is planned for each execution.

- **Plannings.** A planning records each parameter-value read that affects the plan
  (`ParameterReads`): whether a value is present, whether it is a row count, the type of a
  typed hole, and whether the statement holds a value as string text. An execution reuses the
  planning when it has the same settings object and produces the same read outcomes. The reads
  also provide that execution's parameters without planning again.
- **Number holes.** The ClickHouse driver writes numeric placeholder values into the statement
  text. The text determines the literal type: `0.2` and `250.0` are `Float64`, and `250` is
  `UInt8`. A number of a float placeholder is written as float text (`{w:Float64}` with 250
  runs as `250.0`), a number of an integer placeholder as integer text, and number text as it is
  written. Integer text plans as an untyped hole, and the typer uses each execution's value, so
  integers of different types share a planning. Number text with a fraction or an exponent
  plans as a `Float64` hole whatever its value is.
- **Typing.** A kept planning caches its typed, pruned and bound plan with its program for each
  input schema combination (`KeptPlanning.run`). An execution reuses a cached plan when its input
  schemas match and its parameters produce the same types for value-typed holes. A rule that
  checks a hole only with `InMemoryOperands.isConstant`, as for an `IN` item, JSON path key or
  slice offset, reuses the plan for values with the same kind and nullability, regardless of
  integer width. Two schemas of
  an input match when the typing and the pruning read them the same way
  (`InMemorySchemaReads`): the presence, the type and the orderability of each column that the
  statement names, or the whole schema with its column order when a `*` of the statement reads
  the input. A cached plan found for another schema object binds its sources to that
  schema's column positions. A statement that is not kept is typed for each execution
  (`runInMemoryStatement`).
- **Refusals.** The engine keeps a planner refusal with its key. It decides missing input tables,
  row-count refusals, and typer refusals for each execution.
- **Bound.** One planning for each combination of settings and read outcomes that executions
  met. No entry holds a parameter value.

A worker keeps a second cache: the settings object of each settings key it received
(`RECEIVED_SETTINGS` in `statement_ast_dialect.ts` of `packages/clickhouse-sql`), so a worker
has one object for each combination of settings, as the calling thread has. Its owner is the
dialect entry of the realm, its key is `ClickHouseEngineSettings.key`, its bound is the number
of distinct combinations of query settings of the deployment, and it ends with the worker.

### Identity without text

Step N3 built this section (`compiled_plan.ts`, `plan_id.ts`).

- **A plan has three identities.** `QueryPlan.statementKey` is the structural hash of the
  statement AST (`ASTFragment.hash` of its root): each fragment stores the hash of its records
  and of the hashes of the fragments it references, computed while the fragment is written. It
  holds no value. `QueryPlan.key` is the statement key followed by a digest of the values the
  plan binds, by value: the values that the statement holds by position and the values bound
  beside it by name (`planKey`). `QueryPlan.id` is a digest of the statement key (`planId`).
- **The statement key must be equal for equal statements** in every process, and whether the
  fragments of the tree are kept or written for one statement. The key adds nothing to make it
  so; it relies on the hash of step N2.
- **A plan composes its statement once.** `compiledPlan` composes the `ComposedStatement` of
  the compile (`composeIn`, `QueryRenderer.ast`) in a region of the engine's `ExecutionRegions` and reads
  the hash. `DBEngine.plan(compiled, lifetime)` names the owner of that statement. With a
  `DisposableStack` the statement stays open until the stack is disposed, and an execution
  in that time gives it to the engine (`EnginePlan.open`). With `null` the plan closes
  the statement when it has its identity. A plan holds its identity and no open statement
  after either, so a plan can be kept, as a mounted page keeps its `PlannedQuery`. A workflow
  run plans with the lifetime of the run (`withQueryKind`). The other callers pass `null`: the
  query pipeline of a page, the resource commands and the probes.
- **An execution after the close composes again** in a region of the execution
  (`CompiledPlan.open`), as does a reader of the text. A composition after the owner
  of the compile's interning table disposed the table references the process table, which
  writes the fragments of that table's nodes into the region, so the text of a kept plan
  outlives its store.
- **A template invocation with literal slot values** composes its prepared body with each
  value at a statement position. The values contribute to the plan key, while the statement
  key identifies the shared structure.
- **SQL text is printed on demand** (`EnginePlan.text`, `planSQL`): from the open
  statement, or from a composition in a scratch region. The kept statement holds the text of
  a prepared statement (`KeptStatement.text`), which every prepared statement that shares it
  reads; the plan of a compile holds its own. `QueryRenderer.print` prints a composed
  statement as `render` prints the node, with a placeholder for each literal slot value. A
  reader that needs the values binds them when it reads (`textParameters`, `DBDriver.bind`).

| Reader                                                                                       | Reads                                | When                          |
| -------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------- |
| A database request (`executePlan` → `engine.query`), and the result cache key of the request | SQL text, bound values               | Each request                  |
| `plan.semantic()` (replay)                                                                   | Its own render of the authored query | Each call, as before          |
| The `noemata.in_memory_query` span (`db.query.text`, executed SQL, parameters)               | SQL text                             | When the span records         |
| `inMemoryPlannerObserver`                                                                    | SQL text                             | When an observer is installed |
| The provenance of an in-memory result (`Table.source`, read by the debug panel)              | SQL text, executable SQL             | First read of the field       |
| The evaluation key of a page query (`resolvedQueryKey`)                                      | `key`, with the resolved values      | Each evaluation               |
| The `noemata.db.plan_key` span attribute and `RunQuery.planKey`                              | `statementKey`                       | Each plan                     |
| `plan` in `log_comment` and the `+/manage/queries/{PlanId}` route                            | `id`                                 | Each statement                |

- **Plan IDs changed once with this step.** An ID is no longer the digest of the SQL text. A literal in a template slot no longer splits plan
  IDs: before step N2 it was inline text of the statement, and it is a value now. Workflows
  that invoke one template with different literals therefore share an ID.
- **Holes.** Composition provides `QueryPlan.holes` and `QueryPlan.values`. Page and workflow
  queries can resolve context values without printing SQL for in-memory execution. A prepared
  statement fills holes for its own parameters and the root level's values on each
  occurrence (`PreparedStatement.occurrence`). Reading an
  in-memory result's provenance still prints SQL on first access; `tableToIPCBytes` reads that
  provenance when it serializes the table source.

### Sharing and plain buffers

A region is created through one factory, `ASTRegion.create`, whose chunks are
`SharedArrayBuffer`s when the process can share memory with its workers and `ArrayBuffer`s
otherwise. A fragment references another fragment by region ID and offset, in both modes.

A region ID is unique among the regions that one realm created, and a realm has 2^29 - 1 of
them. The owner of the fragments of a run or a render therefore keeps one region and calls
`reset` between runs: `reset` frees every chunk, so every generation changes, and keeps the
first chunks whose buffers take at most 256 KiB together (`AST_RESET_KEPT_BYTES`). It drops
the chunks beyond, which gives back the buffers of one large statement; a chunk that later
takes a dropped index starts with a generation that no handle on the dropped chunk holds.
The scratch regions of renders and the run regions of the engine get this bound from the one
method. The alternative, to give the ID of a disposed region to a new region, needs a
generation per region in every reference record and still allocates buffers per run. A
reader throws `DuplicateASTRegionError` when it is given two regions with one ID.

A region frees whole chunks. `free` changes the generation of a chunk, and the region writes
later fragments into the freed chunk. The generation is word 0 of the chunk's buffer. Disposing
a region changes the generation of every chunk and sets `disposed`. A region also states whether
its fragments outlive a statement (`kept`). The state of a region is three numbers: the chunk
indexes it has given out (`indexCount`), the number of its frees (`freePoint`) and the offset
after the last word of the chunk it writes into (`writePoint`). Two states with equal numbers
hold equal words, because a region without a free writes into one chunk until it adds a chunk.

The transport is in `packages/sql/src/shared/ast/`: the layout (`ast_region_sync.ts`), the
owner's side (`ASTRegionSender`), the holder's side (`ASTRegionHolder`), the statement
(`statement_ast_codec.ts`), the fingerprint of the format (`ast_format.ts`) and the errors that
cross the boundary (`ast_error_codec.ts`). The tasks are in `packages/frames/src/shared/db/`.
`registerStatementTasks` registers `renderStatement` and `executeStatement` in the `sql`
worker kind of a manager, and `statement_task.ts` holds what they share on both sides. The
worker entry serves the controls `syncRegions` and `disposeRegions` of its `WorkerChannel`
(`packages/workers`).

A task is one flat array. A statement in it is the region ID, the offset and the chunk
generation of its root, its regions, its parameter values or their number, and its names. The
regions are those that `StatementAST.regions` lists: the composer knows them, and following
references from the root would read every fragment on the calling thread for each task.

- **A region that is not kept travels with every task.** The task carries the buffers of a
  shared region. Of a plain region it carries the words and strings in use of the chunks that
  hold any, which the worker copies into buffers of that size, so the region of a run costs
  what its statement uses. The worker drops its view when the task ends.
- **A task names each kept region with its state and carries nothing else of it.** A pool has
  one sender, and the pool calls the `dispatch` of a statement task with the `WorkerChannel` of
  the worker that receives it, each time it starts the task on a worker. The sender records,
  for each live worker, the state of each kept region that the worker holds: its index count,
  free point and write point, and for a plain copy the generation, the words in use and the
  strings of each chunk. When the worker lacks a kept region of the task in the region's
  current state, the sender posts one `syncRegions` control to it before the task. The
  control carries what that worker lacks: for a shared region the buffers of the chunks from
  the worker's index count; for a plain region the words written since (`ASTChunk.since`) of
  each chunk that gained words, and the whole content of each chunk that the worker lacks or
  whose generation differs. The worker writes them into its copy (`ASTChunk.receive`) and sets
  the generation word. A worker without the region receives a sync from zeroes, which carries
  every chunk.
- **The sender records each worker's region state.** A worker runs its controls in the order they were
  posted and before every task that the pool starts on it after them, and the pool never
  skips, cancels or moves a control. A task that the pool moves to another worker or returns
  to its queue calls `dispatch` again for the worker that takes it. The worker checks that its
  view of each kept region of the task is in the task's state or a later one: index count and
  free point only grow, and the write point grows while both stay. A shared view compares the
  index count alone, because it reads words and generations in place. A view in an earlier
  state, or a kept region the worker lacks, is a bug of the transport, and the task answers
  with `ASTSyncError`.
- **What a worker holds.** A worker holds a kept region from the first statement it runs that
  names it until the region's disposal or the worker's end. A view is created once and takes
  later chunks and words in place, so the strings a chunk decoded stay with it. A plain kept
  region is a copy with the capacity of the owner's chunks. A worker creates no region of its
  own.
- **What a statement costs.** Each statement is one task and at most one control, for one
  worker and for several. A sync of a shared region carries six numbers and the buffer
  reference of each chunk the worker lacks. A sync of a plain region carries six numbers and,
  for each chunk that the worker lacks or that gained words, eight values and a copy of the
  words written since the worker's copy. A control merges every write to a region since the
  worker's last statement of it. A worker that the pool starts later, also one that replaced a
  worker the pool ended after an abort, receives the whole region with its first statement of
  it. A worker receives the whole region on its first sync, then receives writes since its
  previous sync.
- **A disposal reaches every worker that holds the region.** The sender subscribes once to the
  disposal of each kept region that it sent (`ASTRegion.onDispose`). At the disposal it posts
  one `disposeRegions` control with the region's ID to each worker that holds the region and
  drops the region from its records; a worker that never held the region receives nothing.
  The worker drops its view and its fragment programs of the region before its next task. An
  idle native worker wakes for the control; a busy one runs it after the tasks ahead of it in
  its ring, and a browser worker after its current task.
- **A free reaches every worker that holds the region.** The sender subscribes once to the
  chunk frees of each kept region that it sent (`ASTRegion.onFree`) and notes each freed chunk
  for each worker that holds the region. It posts the chunks noted for a worker in one
  `freeChunks` control, before the sync of the next dispatch to the worker or in a microtask
  after the free, whichever runs first, so an idle worker drops what it keeps for the chunks
  without another task. The chunks that one synchronous pass frees reach a worker in one
  control. A later sync of a reused chunk index comes from a dispatch, which posts the noted
  frees first, so a worker drops the values of a chunk before it reads the chunk's next
  generation. The disposal of a region removes the chunks noted for it.
- **Lifetimes.** The pool owns each channel with its worker and aborts the channel's signal
  when it stops the worker or the worker exits, the close of the pool included. The sender
  drops the record of a worker in its listener on that signal. The abort of the pool's signal
  disposes the sender, which removes its subscriptions to the regions and its listeners on the
  channels, so neither a region nor a channel that outlives the pool holds the sender. A region
  ID is not used again in its realm, so a view that a worker kept is not read as another
  region.
- **A stale read is detected where the fragment is read.** A worker compares the generation of
  the root's chunk with the generation the task names when it receives the statement, and
  again after it read the statement, and discards a result that it produced in between. A
  reader compares the generation that a reference record holds with the chunk of the fragment
  it names (`ASTReader.follow`), so a referenced fragment in a freed chunk is detected too. A
  statement that names a disposed region is refused when it is encoded, and a task whose
  region is disposed between its encoding and its dispatch is refused by the dispatch; both
  reject with `ASTRegionDisposedError`, and the task is not sent. A region disposed after the
  dispatch is dropped by a control behind the task: a shared view finds the generations that
  the owner's disposal changed and answers with `ASTStaleFragmentError`, and a plain copy
  holds the statement's words and the result is valid. The calling thread compares nothing
  after a task. A free during a task changes what a worker reads only in a shared region; a
  plain copy holds the words of its controls.
- **An AST error crosses the boundary as its class.** A worker answers a task with the error,
  and the calling thread throws the same class with the same arguments:
  `ASTStaleFragmentError`, `ASTRegionDisposedError`, `UnknownASTRegionError`,
  `UnknownASTChunkError`, `DuplicateASTRegionError`, `ASTSyncError` for a malformed regions run
  or a view in an earlier state, and `ASTFormatMismatchError`. An aborted task rejects with the
  abort error unchanged. A control that throws stops its worker, and the pool runs the tasks
  that worker had not started on another one.
- **The format is checked per task.** A statement task carries one number, the fingerprint of
  the format's constants and of the dialect's tag table (`astFormatFingerprint`), and a
  `syncRegions` control carries the fingerprint of the format. A worker with another number
  ignores the control and answers the task with `ASTFormatMismatchError`.
- **Same thread.** With the pool disabled the task's function runs on the calling thread on the
  caller's regions, and no bytes move.

The `renderStatement` task sends a statement without parameter values. The worker prints it with
the dialect's printer and returns the text, the position of each parameter name and the
placeholders, and the caller builds the parameter record from its own values. The
`executeStatement` task sends the settings key, the statement and its parameter values, and
every table. The worker plans the statement with its own `FragmentPrograms`, unless the worker
has a kept planning for that statement. The worker then runs the plan as `executeSQL` runs a
finished plan.

## 4. Decisions

Decided on 2026-11-27, except A9.

- **A1. `ast(context)` on every node, kept on closed nodes and on prepared bodies.**
  Alternatives: keep fragments only on `QuerySyntax`, prepared bodies and kept compiles, which
  makes every composite node compose again; or a store keyed by node in the interning table,
  which is a side table.
- **A2. `ast()` returns a fragment, and no object tree is kept.** The parser keeps producing an
  object tree, which is encoded once per text. Alternative: keep object trees on nodes and
  encode a statement when it is sent, which holds the tree twice and pays an encode per send.
  Built: see "What a syntax keeps". What remains decodes a tree on demand: a reduction to
  query nodes with bound values, the facts of a text, and the rollup planners.
- **A3. One mapping from nodes to the dialect: `ast()` and a printer over fragments.**
  `printQueryNodeToSQL` is removed. Alternative: keep the direct printer beside `ast()`, which
  is two definitions of one mapping and needs a differential test for as long as both exist.
- **A4. Parameters are positions in a fragment, and names are assigned at print.** The SQL text
  and the plan IDs change once. Alternative: keep the printer's binding order and names, which
  makes a fragment depend on the fragments printed before it and prevents keeping it.
- **A5. The plan key is a hash of the statement AST, for now.** Plan IDs in `log_comment` change
  once. The key
  includes the parameter values, so workflows produce many keys; a key with lower cardinality
  can replace it later. A plan computes the key on its first read (`QueryPlan.key`); the
  workflow path reads only the statement key and the plan ID. Alternative: keep the text as the
  key, which forces a render per plan.
- **A6. The engine's planner reads fragments.** Alternative: the worker reduces the AST to query
  nodes with `to_query_node.ts` and runs the existing planner. That loads the node classes, the
  function catalog and the telemetry import into the worker, which #3013 removed, and the
  reduction turns constructs without a node form into text leaves.
- **A7. One engine for the worker and the calling thread.** Alternative: the calling thread
  keeps planning from nodes, which leaves two planners to keep equal.
- **A8. The flat format has a tag table that is generated from the AST types.** The prototype
  interns record shapes per process and sends the shape table to each worker. A generated table
  is equal in every process and needs no handshake. Alternative: extend
  `encodeInMemoryPlanValue`, which writes every key of every record and decodes to objects.
- **A9. The unit a region frees is a chunk, and a table frees it when the statement ASTs that
  were open at the release are closed.** A chunk is freed when all its fragments are dropped,
  and a reader detects the free through the chunk's generation, which a fragment handle and a
  reference record hold. Step N2 built the rule as one unit (`ASTChunkRelease`) that can
  change. Alternatives: a lease per fragment taken by each run, which adds work
  per occurrence; or generation checks after each task, which detect a stale read and cannot
  prevent it without shared memory.
- **A10. The worker pool stays disabled by default.**
  The engine on the calling thread is the first path that works. Alternative: enable the pool
  with this step.
- **A11. The prepared form of an instance statement replaces `KeptStatementCompile`.** An
  `InstanceStatement` keeps one `PreparedStatement`, which is the plan of each occurrence: the
  kept statement that `DBEngine.prepare` composed into the kept region of the compile's
  interning table, the shape that the users of the kept statement share (`PreparedShape`: what
  the compile read, its compiler, the plan ID, the result ordering and the occurrence holes),
  the view instance, and the workflow's value vector. The compile result is dropped after the
  preparation. An occurrence whose compile reads the same (`ViewCompiler.rereads`) copies the
  value vector, fills the positions for the statement's own parameters, the root level's
  values (`rootLevelValues`: window bounds and bucket interval values) and the values of each
  nested level that holds them under a placeholder suffix of its own
  (`CompileReads.nestedValues`), then executes the
  prepared statement without compiling, composing, or hashing. A database statement prints its
  text on the first request; every prepared statement that shares the kept statement reads
  that text. If the table releases a kept statement, a held prepared plan composes its source
  tree for each execution. The composition uses the text-hole values that the source tree did
  not take. A later text read also composes the source tree if the kept statement has not printed
  its text. The next occurrence prepares the statement again. Equal
  reads include own parameters with the same names (`CompileReads.own`) and nested levels of
  the same shapes and suffixes. An occurrence whose nested levels of one suffix hold different
  values compiles again, because a compile binds them under two suffixes. A compile that read
  filters, or a level value other than the root level's and the suffixed nested levels' in its
  tree, is not prepared. Each route, of the root or of a nested level, is checked against the
  occurrence's context of its level (`CompileRoute.holds`). The evaluations of threshold,
  extract and burn-rate detections have instance statements. The table lists the entry (`QueryInterningTable.keepStatementAST`)
  and releases its use of the kept statement on a release whose mark does not reach it. An
  `InstanceStatement` that replaces an entry releases it at once
  (`QueryInterningTable.releaseStatementAST`), in constant time apart from dropping its
  fragments. Each execution holds the kept statement (`PreparedStatement.open`). A chunk of a
  released entry is freed after executions that opened it have been disposed.
- **Kept statements are shared by root hash and text holes.** A kept plan composes its statement
  in an `ExecutionRegions` run region and passes the composition to the compile's interning table
  (`QueryInterningTable.keepStatement`). The table keys entries by root hash and the position and
  name of each `text` hole. On a hit, the plan reuses the entry without writing to the kept region.
  On a miss, the table copies the root and its reachable fragments (`ASTWriter.copyReachable`) into
  the kept region and rewrites references between the copies. Each plan reads the shared statement
  with its own values (`KeptStatement.composed`), so literal values remain plan-specific. A failed
  copy drops its partial output. Releasing a prepared statement decrements the entry's user count;
  the last release drops its fragments. The table drops all entries on disposal. Each user's mark
  also marks the compiled tree referenced by the kept root, keeping that tree reachable while any
  user holds the entry.

## 5. Steps

Each step is one PR or a short stack, on top of step H5.

- **N1. Fragments (built).** The flat format, its writer and reader and the region for shared
  and plain buffers in `packages/sql/src/shared/ast/`, and the tag table, the encoder and the
  printer over fragments in `packages/clickhouse-sql`. The round-trip corpus of the AST
  printer runs against the fragment printer.
- **N2. `ast()` (built).** The dialect's mapping from each node kind to a fragment, kept
  fragments on text leaves, closed nodes and prepared bodies, regions owned by the interning
  tables and by a render, the bindings of named parameters, a mark for a nested level whose
  offset `plan.semantic()` reports, the count of live fragments per chunk, and the release
  rule of decision A9. The dialect renders through `ast()` and the fragment printer, and
  `print(tree)` encodes a tree and prints its fragment, so the fragment printer is the one
  printer. A `QuerySyntax` keeps the fragment of its parse and no object tree (decision A2).
  Open: a plan holds no statement AST, and the fleet is not recorded again.
- **N3. Identity (built).** The structural hash of a statement AST as the statement key of a
  plan, the plan key with the values by value, the plan ID from the statement key, one
  composition for a plan and its executions within a lifetime, and text on demand ("Identity
  without text").
- **N4. The engine on the calling thread (built).** A planner that reads fragments and emits
  `PlanCode`, behind `InMemoryEngine`. `tryInMemoryQuery` calls the engine with the statement
  AST and the settings object. The step removed the planner over `NodeRead`, `runInline` for
  statements, the statement form of `executeSQL` with its fragment handles, and
  `MISSING_FRAGMENTS`. The tests that compared the two planners became records of the planner
  over fragments: its outcomes over the statement corpora, by refusal keyword, and its results
  for statements built as query nodes (`clickhouse_statement_reader.test.ts`,
  `clickhouse_node_statements.test.ts`). A use of a template or a macro in an expression
  position is a composition over the fragment of its body: the macro recognizers read the
  calls of an expansion in the body and its operand through the hole. The planner types a
  parameter as the literal that the dialect's reader returns for its value
  (`StatementReader.parameterLiterals`). For ClickHouse that is the literal the driver writes into
  the statement text, a number or number text included (`clickhouseLiteralValue` in
  `placeholder_literal_value.ts`), because the executed statement holds that text.
- **N5. The engine in the worker (built).** A task carries a statement AST. The worker entry
  imports the planner over fragments, the dialect's statement reader and the fragment printer,
  and `sql_worker_imports.test.ts` lists the boundary. The `renderStatement` and
  `executeStatement` tasks are tested in both buffer modes with a worker that starts without
  regions (`create_statement_renderer.test.ts`, `create_statement_executor.test.ts`). Each pool
  owner registers the tasks through `createClickHouseInMemoryRuntime`.
- **N6. Measurements and the pool default.** Section 6.
- **Later.** Prepared statements in the worker, with a release that follows the owner on the
  calling thread; an adapter for chDB or DuckDB.

## 6. Measurements

- Main-thread CPU per occurrence in the soak benchmark with one SQL worker, before and after
  step N5. This is the purpose of the plan.
- CPU per occurrence without workers, before and after step N4. It must not rise.
- Per statement: the time to compose a statement AST, to plan it and to print it, and the bytes
  of its fragments.
- Per store: the bytes of kept fragments at 200 to 6,000 workflows, and the bytes that a release
  frees in the churn run.
