import type {
  ClickHouseColumnsMatch,
  ClickHouseColumnsTransformer,
  ClickHouseExpression,
  ClickHouseFrameBound,
  ClickHouseGroupBy,
  ClickHouseLimit,
  ClickHouseLimitBound,
  ClickHouseNode,
  ClickHouseQueryExpression,
  ClickHouseRelation,
  ClickHouseSelect,
  ClickHouseSetting,
  ClickHouseSort,
  ClickHouseStringNode,
  ClickHouseWindowSpec,
  ClickHouseWithItem,
} from './ast.ts';

/**
 * Traversal and rewriting for ClickHouse syntax trees.
 *
 * @module
 */

/** Visit every direct child node of `node`, in source order. */
export function forEachChild(node: ClickHouseNode, visit: (child: ClickHouseNode) => void): void {
  if ('select' in node) {
    forEachSelectChild(node.select, visit);
  } else if ('set_operation' in node) {
    visit(node.set_operation.first);
    for (const operand of node.set_operation.rest) {
      visit(operand.query);
    }
  } else if ('call' in node) {
    const { call } = node;
    if (call.parameters !== undefined) {
      call.parameters.forEach(visit);
    }
    call.args.forEach(visit);
    if (call.filter !== undefined) {
      visit(call.filter);
    }
    if (call.over !== undefined && typeof call.over !== 'string') {
      forEachWindowChild(call.over, visit);
    }
  } else if ('aliased' in node) {
    visit(node.aliased.expression);
  } else if ('case' in node) {
    if (node.case.operand !== undefined) {
      visit(node.case.operand);
    }
    for (const branch of node.case.branches) {
      visit(branch.when);
      visit(branch.then);
    }
    if (node.case.else !== undefined) {
      visit(node.case.else);
    }
  } else if ('cast' in node) {
    visit(node.cast.expression);
  } else if ('lambda' in node) {
    visit(node.lambda.body);
  } else if ('interval' in node) {
    visit(node.interval.value);
  } else if ('extract' in node) {
    visit(node.extract.expression);
  } else if ('between' in node) {
    visit(node.between.expression);
    visit(node.between.lower);
    visit(node.between.upper);
  } else if ('subquery' in node) {
    visit(node.subquery.query);
  } else if ('array' in node) {
    node.array.items.forEach(visit);
  } else if ('tuple' in node) {
    node.tuple.items.forEach(visit);
  } else if ('map' in node) {
    for (const entry of node.map.entries) {
      visit(entry.key);
      visit(entry.value);
    }
  } else if ('star' in node) {
    if (node.star.like !== undefined) {
      visit(node.star.like.pattern);
    }
    forEachTransformerChild(node.star.transformers, visit);
  } else if ('columns' in node) {
    if ('pattern' in node.columns.match) {
      visit(node.columns.match.pattern);
    }
    forEachTransformerChild(node.columns.transformers, visit);
  } else if ('table' in node) {
    forEachModifierChild(node.table, visit);
  } else if ('table_function' in node) {
    node.table_function.args.forEach(visit);
    forEachModifierChild(node.table_function, visit);
  } else if ('derived' in node) {
    visit(node.derived.query);
    forEachModifierChild(node.derived, visit);
  } else if ('join' in node) {
    visit(node.join.left);
    visit(node.join.right);
    if (node.join.on !== undefined) {
      visit(node.join.on);
    }
    if (node.join.using !== undefined) {
      node.join.using.forEach(visit);
    }
  } else if ('array_join' in node) {
    visit(node.array_join.left);
    node.array_join.items.forEach(visit);
  }
  // identifier, number, string, null, bool, param and raw are leaves.
}

function forEachSelectChild(
  select: ClickHouseSelect,
  visit: (child: ClickHouseNode) => void,
): void {
  if (select.with !== undefined) {
    for (const item of select.with.items) {
      if ('cte' in item) {
        visit(item.cte.query);
      } else {
        visit(item.scalar.expression);
      }
    }
  }
  if (select.distinct?.on !== undefined) {
    select.distinct.on.forEach(visit);
  }
  select.items.forEach(visit);
  if (select.from !== undefined) {
    visit(select.from);
  }
  if (select.prewhere !== undefined) {
    visit(select.prewhere);
  }
  if (select.where !== undefined) {
    visit(select.where);
  }
  if (select.group_by !== undefined) {
    forEachGroupByChild(select.group_by, visit);
  }
  if (select.having !== undefined) {
    visit(select.having);
  }
  if (select.windows !== undefined) {
    for (const window of select.windows) {
      forEachWindowChild(window.spec, visit);
    }
  }
  if (select.qualify !== undefined) {
    visit(select.qualify);
  }
  if (select.order_by !== undefined) {
    for (const sort of select.order_by) {
      forEachSortChild(sort, visit);
    }
  }
  if (select.interpolate !== undefined) {
    for (const item of select.interpolate) {
      if (item.expression !== undefined) {
        visit(item.expression);
      }
    }
  }
  if (select.limit_by !== undefined) {
    if (select.limit_by.offset !== undefined) {
      visit(select.limit_by.offset);
    }
    visit(select.limit_by.count);
    if (Array.isArray(select.limit_by.by)) {
      select.limit_by.by.forEach(visit);
    }
  }
  if (select.limit !== undefined) {
    forEachLimitChild(select.limit, visit);
  }
  if (select.offset !== undefined) {
    visit(select.offset);
  }
  if (select.settings !== undefined) {
    forEachSettingChild(select.settings, visit);
  }
  if (select.into_outfile !== undefined) {
    visit(select.into_outfile.path);
    if (select.into_outfile.compression !== undefined) {
      visit(select.into_outfile.compression.method);
      if (select.into_outfile.compression.level !== undefined) {
        visit(select.into_outfile.compression.level);
      }
    }
  }
  if (select.format?.settings !== undefined) {
    forEachSettingChild(select.format.settings, visit);
  }
}

function forEachSettingChild(
  settings: ClickHouseSetting[],
  visit: (child: ClickHouseNode) => void,
): void {
  for (const setting of settings) {
    if (setting.value !== undefined) {
      visit(setting.value);
    }
  }
}

function forEachGroupByChild(
  groupBy: ClickHouseGroupBy,
  visit: (child: ClickHouseNode) => void,
): void {
  if ('items' in groupBy) {
    groupBy.items.forEach(visit);
  } else if ('grouping_sets' in groupBy) {
    for (const set of groupBy.grouping_sets) {
      set.forEach(visit);
    }
  }
}

function forEachLimitChild(limit: ClickHouseLimit, visit: (child: ClickHouseNode) => void): void {
  if ('rows' in limit) {
    visit(limit.rows.count);
    return;
  }
  if ('until' in limit) {
    forEachLimitBoundChild(limit.until.bound, visit);
    visit(limit.until.end);
    return;
  }
  forEachLimitBoundChild(limit.after.bound, visit);
  visit(limit.after.start);
  if (limit.after.until !== undefined) {
    visit(limit.after.until);
  }
}

function forEachLimitBoundChild(
  bound: ClickHouseLimitBound | undefined,
  visit: (child: ClickHouseNode) => void,
): void {
  if (bound === undefined) {
    return;
  }
  if (bound.offset !== undefined) {
    visit(bound.offset);
  }
  visit(bound.count);
}

function forEachSortChild(sort: ClickHouseSort, visit: (child: ClickHouseNode) => void): void {
  visit(sort.expression);
  if (sort.collate !== undefined) {
    visit(sort.collate);
  }
  if (sort.fill !== undefined) {
    for (const bound of [sort.fill.from, sort.fill.to, sort.fill.step, sort.fill.staleness]) {
      if (bound !== undefined) {
        visit(bound);
      }
    }
  }
}

function forEachWindowChild(
  spec: ClickHouseWindowSpec,
  visit: (child: ClickHouseNode) => void,
): void {
  if (spec.partition_by !== undefined) {
    spec.partition_by.forEach(visit);
  }
  if (spec.order_by !== undefined) {
    for (const sort of spec.order_by) {
      forEachSortChild(sort, visit);
    }
  }
  if (spec.frame !== undefined) {
    forEachBoundChild(spec.frame.start, visit);
    if (spec.frame.end !== undefined) {
      forEachBoundChild(spec.frame.end, visit);
    }
  }
}

function forEachBoundChild(
  bound: ClickHouseFrameBound,
  visit: (child: ClickHouseNode) => void,
): void {
  if ('preceding' in bound) {
    visit(bound.preceding.offset);
  } else if ('following' in bound) {
    visit(bound.following.offset);
  }
}

function forEachTransformerChild(
  transformers: ClickHouseColumnsTransformer[] | undefined,
  visit: (child: ClickHouseNode) => void,
): void {
  if (transformers === undefined) {
    return;
  }
  for (const transformer of transformers) {
    if ('except' in transformer) {
      if ('pattern' in transformer.except.match) {
        visit(transformer.except.match.pattern);
      }
    } else if ('replace' in transformer) {
      for (const item of transformer.replace.items) {
        visit(item.expression);
      }
    } else {
      visit(transformer.apply.expression);
    }
  }
}

function forEachModifierChild(
  modifiers: { sample?: { ratio: ClickHouseExpression; offset?: ClickHouseExpression } },
  visit: (child: ClickHouseNode) => void,
): void {
  if (modifiers.sample !== undefined) {
    visit(modifiers.sample.ratio);
    if (modifiers.sample.offset !== undefined) {
      visit(modifiers.sample.offset);
    }
  }
}

/**
 * Visit `node` and every node beneath it, parents before children. Returning
 * `false` from `visit` skips the node's subtree, which is how a consumer keeps
 * a subquery's scope out of the enclosing expression's analysis.
 */
export function walk(node: ClickHouseNode, visit: (node: ClickHouseNode) => boolean | void): void {
  if (visit(node) === false) {
    return;
  }
  forEachChild(node, (child) => walk(child, visit));
}

/** Rebuilds `node` with mapped children and drops spans from changed nodes. */
function mapChildren<N extends ClickHouseNode>(
  node: N,
  mapChild: (child: ClickHouseNode) => ClickHouseNode,
): N {
  const expression = (child: ClickHouseExpression): ClickHouseExpression =>
    mapChild(child) as ClickHouseExpression;
  const query = (child: ClickHouseQueryExpression): ClickHouseQueryExpression =>
    mapChild(child) as ClickHouseQueryExpression;
  const relation = (child: ClickHouseRelation): ClickHouseRelation =>
    mapChild(child) as ClickHouseRelation;
  const list = (items: ClickHouseExpression[]): ClickHouseExpression[] =>
    mapList(items, expression);

  const rebuilt = mapNode(node, { expression, query, relation, list });
  return (rebuilt === node ? node : rebuilt) as N;
}

interface Mappers {
  expression: (child: ClickHouseExpression) => ClickHouseExpression;
  query: (child: ClickHouseQueryExpression) => ClickHouseQueryExpression;
  relation: (child: ClickHouseRelation) => ClickHouseRelation;
  list: (items: ClickHouseExpression[]) => ClickHouseExpression[];
}

/** Map a list, keeping the input array when no item changed. */
function mapList<T>(items: T[], map: (item: T) => T): T[] {
  let out: T[] | undefined;
  for (let i = 0; i < items.length; i++) {
    const mapped = map(items[i]!);
    if (out === undefined && mapped !== items[i]) {
      out = items.slice(0, i);
    }
    if (out !== undefined) {
      out.push(mapped);
    }
  }
  return out ?? items;
}

/** Map an optional value, keeping `undefined` and identity. */
function mapOptional<T>(value: T | undefined, map: (value: T) => T): T | undefined {
  return value === undefined ? undefined : map(value);
}

/** Does any field of `after` differ from the same field of `before`? */
function changed(before: object, after: object): boolean {
  const from = before as Record<string, unknown>;
  const to = after as Record<string, unknown>;
  for (const key in to) {
    if (to[key] !== from[key]) {
      return true;
    }
  }
  return false;
}

function rebuild<N extends ClickHouseNode, K extends keyof N & string>(
  node: N,
  key: K,
  payload: Record<string, unknown>,
): N {
  const before = node[key] as Record<string, unknown>;
  if (!changed(before, payload)) {
    return node;
  }
  return { [key]: { ...before, ...payload } } as unknown as N;
}

function mapNode(node: ClickHouseNode, m: Mappers): ClickHouseNode {
  if ('select' in node) {
    return rebuild(node, 'select', mapSelect(node.select, m));
  }
  if ('set_operation' in node) {
    const first = m.query(node.set_operation.first);
    const rest = mapList(node.set_operation.rest, (operand) => {
      const mapped = m.query(operand.query);
      return mapped === operand.query ? operand : { ...operand, query: mapped };
    });
    return rebuild(node, 'set_operation', { first, rest });
  }
  if ('call' in node) {
    const { call } = node;
    const payload: Record<string, unknown> = {
      args: m.list(call.args),
      parameters: mapOptional(call.parameters, m.list),
      filter: mapOptional(call.filter, m.expression),
      over:
        call.over === undefined || typeof call.over === 'string'
          ? call.over
          : mapWindowSpec(call.over, m),
    };
    return rebuild(node, 'call', payload);
  }
  if ('aliased' in node) {
    return rebuild(node, 'aliased', { expression: m.expression(node.aliased.expression) });
  }
  if ('case' in node) {
    const branches = mapList(node.case.branches, (branch) => {
      const when = m.expression(branch.when);
      const then = m.expression(branch.then);
      return when === branch.when && then === branch.then ? branch : { when, then };
    });
    return rebuild(node, 'case', {
      operand: mapOptional(node.case.operand, m.expression),
      branches,
      else: mapOptional(node.case.else, m.expression),
    });
  }
  if ('cast' in node) {
    return rebuild(node, 'cast', { expression: m.expression(node.cast.expression) });
  }
  if ('lambda' in node) {
    return rebuild(node, 'lambda', { body: m.expression(node.lambda.body) });
  }
  if ('interval' in node) {
    return rebuild(node, 'interval', { value: m.expression(node.interval.value) });
  }
  if ('extract' in node) {
    return rebuild(node, 'extract', { expression: m.expression(node.extract.expression) });
  }
  if ('between' in node) {
    return rebuild(node, 'between', {
      expression: m.expression(node.between.expression),
      lower: m.expression(node.between.lower),
      upper: m.expression(node.between.upper),
    });
  }
  if ('subquery' in node) {
    return rebuild(node, 'subquery', { query: m.query(node.subquery.query) });
  }
  if ('array' in node) {
    return rebuild(node, 'array', { items: m.list(node.array.items) });
  }
  if ('tuple' in node) {
    return rebuild(node, 'tuple', { items: m.list(node.tuple.items) });
  }
  if ('map' in node) {
    const entries = mapList(node.map.entries, (entry) => {
      const key = m.expression(entry.key);
      const value = m.expression(entry.value);
      return key === entry.key && value === entry.value ? entry : { key, value };
    });
    return rebuild(node, 'map', { entries });
  }
  if ('star' in node) {
    return rebuild(node, 'star', {
      like: mapOptional(node.star.like, (like) => {
        const pattern = m.expression(like.pattern) as ClickHouseStringNode;
        return pattern === like.pattern ? like : { ...like, pattern };
      }),
      transformers: mapOptional(node.star.transformers, (t) => mapTransformers(t, m)),
    });
  }
  if ('columns' in node) {
    return rebuild(node, 'columns', {
      match: mapColumnsMatch(node.columns.match, m),
      transformers: mapOptional(node.columns.transformers, (t) => mapTransformers(t, m)),
    });
  }
  if ('table' in node) {
    return rebuild(node, 'table', mapModifiers(node.table, m));
  }
  if ('table_function' in node) {
    return rebuild(node, 'table_function', {
      args: m.list(node.table_function.args),
      ...mapModifiers(node.table_function, m),
    });
  }
  if ('derived' in node) {
    return rebuild(node, 'derived', {
      query: m.query(node.derived.query),
      ...mapModifiers(node.derived, m),
    });
  }
  if ('join' in node) {
    return rebuild(node, 'join', {
      left: m.relation(node.join.left),
      right: m.relation(node.join.right),
      on: mapOptional(node.join.on, m.expression),
      using: mapOptional(node.join.using, m.list),
    });
  }
  if ('array_join' in node) {
    return rebuild(node, 'array_join', {
      left: m.relation(node.array_join.left),
      items: m.list(node.array_join.items),
    });
  }
  return node;
}

function mapSelect(select: ClickHouseSelect, m: Mappers): Record<string, unknown> {
  return {
    with: mapOptional(select.with, (clause) => {
      const items = mapList(clause.items, (item): ClickHouseWithItem => {
        if ('cte' in item) {
          const query = m.query(item.cte.query);
          return query === item.cte.query ? item : { cte: { ...item.cte, query } };
        }
        const expression = m.expression(item.scalar.expression);
        return expression === item.scalar.expression
          ? item
          : { scalar: { ...item.scalar, expression } };
      });
      return items === clause.items ? clause : { ...clause, items };
    }),
    distinct: mapOptional(select.distinct, (distinct) => {
      const on = mapOptional(distinct.on, m.list);
      return on === distinct.on ? distinct : { ...distinct, on };
    }),
    items: m.list(select.items),
    from: mapOptional(select.from, m.relation),
    prewhere: mapOptional(select.prewhere, m.expression),
    where: mapOptional(select.where, m.expression),
    group_by: mapOptional(select.group_by, (groupBy) => mapGroupBy(groupBy, m)),
    having: mapOptional(select.having, m.expression),
    windows: mapOptional(select.windows, (windows) =>
      mapList(windows, (window) => {
        const spec = mapWindowSpec(window.spec, m);
        return spec === window.spec ? window : { ...window, spec };
      }),
    ),
    qualify: mapOptional(select.qualify, m.expression),
    order_by: mapOptional(select.order_by, (sorts) => mapList(sorts, (sort) => mapSort(sort, m))),
    interpolate: mapOptional(select.interpolate, (items) =>
      mapList(items, (item) => {
        const expression = mapOptional(item.expression, m.expression);
        return expression === item.expression ? item : { ...item, expression };
      }),
    ),
    limit_by: mapOptional(select.limit_by, (limitBy) => {
      const payload = {
        count: m.expression(limitBy.count),
        offset: mapOptional(limitBy.offset, m.expression),
        by: Array.isArray(limitBy.by) ? m.list(limitBy.by) : limitBy.by,
      };
      return changed(limitBy, payload) ? { ...limitBy, ...payload } : limitBy;
    }),
    limit: mapOptional(select.limit, (limit) => mapLimit(limit, m)),
    offset: mapOptional(select.offset, m.expression),
    settings: mapOptional(select.settings, (settings) => mapSettings(settings, m)),
    into_outfile: mapOptional(select.into_outfile, (outfile) => {
      const path = m.expression(outfile.path) as ClickHouseStringNode;
      const compression = mapOptional(outfile.compression, (compression) => {
        const method = m.expression(compression.method) as ClickHouseStringNode;
        const level = mapOptional(compression.level, m.expression);
        return method === compression.method && level === compression.level
          ? compression
          : { ...compression, method, level };
      });
      return path === outfile.path && compression === outfile.compression
        ? outfile
        : { ...outfile, path, compression };
    }),
    format: mapOptional(select.format, (format) => {
      const settings = mapOptional(format.settings, (s) => mapSettings(s, m));
      return settings === format.settings ? format : { ...format, settings };
    }),
  };
}

function mapSettings(settings: ClickHouseSetting[], m: Mappers): ClickHouseSetting[] {
  return mapList(settings, (setting) => {
    const value = mapOptional(setting.value, m.expression);
    return value === setting.value ? setting : { ...setting, value };
  });
}

function mapGroupBy(groupBy: ClickHouseGroupBy, m: Mappers): ClickHouseGroupBy {
  if ('items' in groupBy) {
    const items = m.list(groupBy.items);
    return items === groupBy.items ? groupBy : { ...groupBy, items };
  }
  if ('grouping_sets' in groupBy) {
    const sets = mapList(groupBy.grouping_sets, m.list);
    return sets === groupBy.grouping_sets ? groupBy : { grouping_sets: sets };
  }
  return groupBy;
}

function mapLimit(limit: ClickHouseLimit, m: Mappers): ClickHouseLimit {
  if ('rows' in limit) {
    const count = m.expression(limit.rows.count);
    return count === limit.rows.count ? limit : { rows: { ...limit.rows, count } };
  }
  if ('until' in limit) {
    const payload = {
      bound: mapOptional(limit.until.bound, (bound) => mapLimitBound(bound, m)),
      end: m.expression(limit.until.end),
    };
    return changed(limit.until, payload) ? { until: { ...limit.until, ...payload } } : limit;
  }
  const payload = {
    bound: mapOptional(limit.after.bound, (bound) => mapLimitBound(bound, m)),
    start: m.expression(limit.after.start),
    until: mapOptional(limit.after.until, m.expression),
  };
  return changed(limit.after, payload) ? { after: { ...limit.after, ...payload } } : limit;
}

function mapLimitBound(bound: ClickHouseLimitBound, m: Mappers): ClickHouseLimitBound {
  const payload = {
    count: m.expression(bound.count),
    offset: mapOptional(bound.offset, m.expression),
  };
  return changed(bound, payload) ? { ...bound, ...payload } : bound;
}

function mapSort(sort: ClickHouseSort, m: Mappers): ClickHouseSort {
  const payload = {
    expression: m.expression(sort.expression),
    collate: mapOptional(sort.collate, m.expression),
    fill: mapOptional(sort.fill, (fill) => {
      const mapped = {
        from: mapOptional(fill.from, m.expression),
        to: mapOptional(fill.to, m.expression),
        step: mapOptional(fill.step, m.expression),
        staleness: mapOptional(fill.staleness, m.expression),
      };
      return changed(fill, mapped) ? { ...fill, ...mapped } : fill;
    }),
  };
  return changed(sort, payload) ? { ...sort, ...payload } : sort;
}

function mapWindowSpec(spec: ClickHouseWindowSpec, m: Mappers): ClickHouseWindowSpec {
  const payload = {
    partition_by: mapOptional(spec.partition_by, m.list),
    order_by: mapOptional(spec.order_by, (sorts) => mapList(sorts, (sort) => mapSort(sort, m))),
    frame: mapOptional(spec.frame, (frame) => {
      const start = mapBound(frame.start, m);
      const end = mapOptional(frame.end, (bound) => mapBound(bound, m));
      return start === frame.start && end === frame.end ? frame : { ...frame, start, end };
    }),
  };
  return changed(spec, payload) ? { ...spec, ...payload } : spec;
}

function mapBound(bound: ClickHouseFrameBound, m: Mappers): ClickHouseFrameBound {
  if ('preceding' in bound) {
    const offset = m.expression(bound.preceding.offset);
    return offset === bound.preceding.offset ? bound : { preceding: { offset } };
  }
  if ('following' in bound) {
    const offset = m.expression(bound.following.offset);
    return offset === bound.following.offset ? bound : { following: { offset } };
  }
  return bound;
}

function mapColumnsMatch(match: ClickHouseColumnsMatch, m: Mappers): ClickHouseColumnsMatch {
  if ('pattern' in match) {
    const pattern = m.expression(match.pattern) as ClickHouseStringNode;
    return pattern === match.pattern ? match : { pattern };
  }
  return match;
}

function mapTransformers(
  transformers: ClickHouseColumnsTransformer[],
  m: Mappers,
): ClickHouseColumnsTransformer[] {
  return mapList(transformers, (transformer): ClickHouseColumnsTransformer => {
    if ('except' in transformer) {
      const match = mapColumnsMatch(transformer.except.match, m);
      return match === transformer.except.match
        ? transformer
        : { except: { ...transformer.except, match } };
    }
    if ('replace' in transformer) {
      const items = mapList(transformer.replace.items, (item) => {
        const expression = m.expression(item.expression);
        return expression === item.expression ? item : { ...item, expression };
      });
      return items === transformer.replace.items
        ? transformer
        : { replace: { ...transformer.replace, items } };
    }
    const expression = m.expression(transformer.apply.expression);
    return expression === transformer.apply.expression ? transformer : { apply: { expression } };
  });
}

function mapModifiers(
  modifiers: { sample?: { ratio: ClickHouseExpression; offset?: ClickHouseExpression } },
  m: Mappers,
): Record<string, unknown> {
  return {
    sample: mapOptional(modifiers.sample, (sample) => {
      const ratio = m.expression(sample.ratio);
      const offset = mapOptional(sample.offset, m.expression);
      return ratio === sample.ratio && offset === sample.offset
        ? sample
        : { ...sample, ratio, offset };
    }),
  };
}

/**
 * Rewrite a tree bottom-up. `rewrite` sees every node after its children have
 * been rewritten and returns the node to keep in its place — the same node,
 * or a replacement. Untouched subtrees are shared with the input.
 */
export function transform<N extends ClickHouseNode>(
  node: N,
  rewrite: (node: ClickHouseNode) => ClickHouseNode,
): N {
  const mapped = mapChildren(node, (child) => transform(child, rewrite));
  return rewrite(mapped) as N;
}
