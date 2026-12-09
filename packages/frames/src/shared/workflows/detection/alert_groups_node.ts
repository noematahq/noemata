import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { InternedObjectNode, type InternedObjectParts } from '@noemata/sql/interned_object_node.ts';
import type {
  QueryAliasedSelectItemNode,
  QuerySelectItemNode,
  QuerySortNode,
} from '@noemata/sql/query_node.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { ALERT_JOIN_ALIASES } from './alert_columns.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import { DetectionGroupIdentity } from './detection_record.ts';

/** The values an {@link AlertGroupsNode} is built from. */
export interface AlertGroupsBody {
  /** The alert machine's group dimensions. */
  readonly names: readonly string[];
}

/**
 * The parts of the alert machine that its group dimensions fix: the key item
 * that an alerting detection's evaluation statement selects
 * (`DetectionGroupIdentity.key`), and the instance items of the join that
 * read each dimension's value from the evaluation or the carried state. The
 * join condition and the duplicate count read the key column, so they are
 * the same for every grouping. The admission ranking of a machine with a
 * limit breaks ties by the dimensions' values ({@link valueSorts}). A
 * detection node builds it at document parse with the builders of its
 * document (`build.object`), so detections with the same group dimensions
 * share one node.
 */
export class AlertGroupsNode extends InternedObjectNode<'alert_groups', AlertGroupsBody> {
  static override readonly internedKind = 'alert_groups';
  /** The identity of the group dimensions: the group key, and the label the transitions record. */
  readonly identity: DetectionGroupIdentity;
  /**
   * `<group key> AS noemata.internal.alert.key`, the last item of an alerting
   * detection's evaluation statement, which the join matches against the
   * carried state's key.
   */
  readonly keyItem: QueryAliasedSelectItemNode;
  /** `coalesce(c.<name>, p.<name>) AS <name>` of each dimension. */
  readonly instanceItems: QueryListNode<QuerySelectItemNode>;
  /**
   * Each dimension's value, ascending: the last keys of the admission
   * ranking of a machine with a limit, which compare the values in their own
   * types.
   */
  readonly valueSorts: readonly QuerySortNode[];

  constructor(parts: InternedObjectParts<AlertGroupsBody>) {
    super(AlertGroupsNode.internedKind, parts);
    const { body, build } = parts;
    this.identity = new DetectionGroupIdentity(build, body.names);
    this.keyItem = build.selectItemAs(ALERT_KEY_COLUMN, this.identity.key);
    const values = body.names.map((name) =>
      build.coalesceCall([
        build.ident([ALERT_JOIN_ALIASES.evaluation, name]),
        build.ident([ALERT_JOIN_ALIASES.prior, name]),
      ]),
    );
    this.instanceItems = build.nodeList(
      body.names.map((name, index) => build.selectItemAs(name, values[index]!)),
    );
    this.valueSorts = values.map((value) => build.ascending(value));
  }

  /** Passes the identity of the groups, the key item, the instance items and the value sorts to `mark`. */
  override markInterned(mark: InternedMark): void {
    this.identity.markInterned(mark);
    mark.node(this.keyItem);
    mark.node(this.instanceItems);
    for (const sort of this.valueSorts) {
      mark.node(sort);
    }
  }

  /** See {@link AlertGroupsBody.names}. */
  get names(): readonly string[] {
    return this.body.names;
  }
}
