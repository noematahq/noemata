# Explore metrics — page reference

`<host>/+/explore/metrics` charts the readable measures in the host route's
view. The page is available on any route whose view declares measures.

## Scope

- The page inherits the host route's view, scope, and settings. It has no frame
  file; a frame requires a `view` and would replace the host route's view.
- `measures` reads `@expr/from_view_measures` with `where: "Readable"`. The result
  includes each measure's `Table`, `DeclaredIn`, `Name`, `Title`, `Kind`,
  `Format`, and `Identity`, including measures from imported tables. Measures
  that lowering drops, such as `distribution`, are not readable and do not appear.
- Each tile queries its measure from its own table through
  `@expr/timeseries_query`, with `from` set to `@expr/struct/query`
  `{ identifier: measure.Table }`.
- The page file declares two private block templates. `measure_tile` takes a
  measure row, the mode, and the breakdown dimension, and draws the plot for
  that mode. `measure_line` draws one line for a measure; `measure_tile` uses
  it for **Overview** and for a measure that does not break down.

## Controls

- **Table**, **Kind**, and **Measures** filter the listed measures. The
  measure picker searches by title.
- With no table selected, the page lists each measure once, on the table that
  defines it (`Table = DeclaredIn`). Selecting a table lists every readable
  measure of that table, including the measures it inherits from the table it
  derives from.
- The y axis of a `counter`, `rate`, or `observations` measure includes zero,
  because those measures represent amounts. `level`, `sli`, `mean`, `minimum`,
  `maximum`, and `quantile` measures fit the axis to the data, which keeps small
  changes visible.
- **Overview** draws one line per measure.
- **Break down** groups each measure by the selected dimension. The dimension
  options are the `Identity` expressions of the listed tables, and the default
  is `ServiceName`. A measure whose table does not have the dimension in its
  `Identity` is drawn as one line and sorted after the measures that break
  down.
- **Compare** draws the current range and the comparison period as a dashed
  line. The period comes from the timerange picker's comparison, shown beside
  the range by `@block/timerange { comparison: true }`.
- The page has one section for each table with a listed measure, sorted by
  table name. A section lists its measures in three columns. Tiles share a
  crosshair that lists the top five series.
- Each section checks its table for rows with `SELECT 1 … LIMIT 1`, using the
  route's scope and the page's time range. The query has a 2 s `partial`
  timeout. A section whose query returns no row starts collapsed and shows
  `No rows found for this route and time range`. Expanding the section runs
  its tiles.
- In **Compare**, a section whose query returns no row runs the same query on
  the comparison period. The section starts collapsed only when neither period
  returns a row, and then shows `No rows found for this route in either period`.
- `@block/foreach` identifies a section by its table (`key: "Table"`). A
  section that the viewer collapsed or expanded keeps that state while a filter
  still lists its table. A section that a filter removes starts from its probe
  again when it returns.
- Tiles query their measures when they scroll into view.

## Limits

- Titles default to the measure name, so two tables can show tiles with the
  same title. The section names the table, and the tile description names the
  measure kind.
- A section starts collapsed if its probe reaches the 2 s timeout before
  finding a matching row, even when the table has rows.
- The probe reads the table, not a measure. In a table with rows, a measure
  whose own filter matches none of them shows `No data`.
- A table that sets `disable_auto_scope`, such as the burn-rate readings of
  `@core/views/workflows`, is not filtered by the host's route params, so a
  service route also charts other services' readings.
- Break down draws every value of the dimension. The page does not limit the
  number of series.
- Query parameters accept scalar values, so the page passes the selected
  measure names as JSON text built with `@expr/handlebars` and reads them with
  `has(JSONExtract(…, 'Array(String)'), Name)`.
- A derived table lists every measure of its base, including a measure whose
  own filter excludes most of the derived table's rows. `EntryRequestCount`
  counts entry spans, so on `db_calls` of `@opentelemetry` it counts only the
  database calls that are also entry spans.
- Break down reads `timeseries.identity`. A table without `timeseries`, such as
  the trace tables, has no dimensions, so its measures don't break down even
  when the table has a `ServiceName` column.
- `/+/explore/metrics` fails with `PageViewSourceError` at the workspace root,
  which has no frame or view.
- Each tile runs a separate query. Under `@clickhouse`, each metrics tile
  took about 3.5 s on the server for a one-hour window.
