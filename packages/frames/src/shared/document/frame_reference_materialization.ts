import { escapePointerSegment } from '@noemata/cwd/json';
import { parseEntryRef } from '../catalog/entry_ref.ts';
import {
  dataContext,
  declarationContext,
  mapContext,
  type AuthoredContext,
  type MaterializationServices,
} from './authored_context.ts';
import { linkTargetsOf } from './link_positions.ts';

type ResolveRelativeId = MaterializationServices['resolveRelativeId'];

/** Resolves the authored references of a link target. */
export interface LinkReferenceResolvers {
  /** Resolves a relative route; `pointer` locates the route for an issue. */
  route: ResolveRelativeId;
  /** Resolves a workspace file path authored in the document. */
  path: (path: string) => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolves a route string or an object's literal `route`. Leaves expression
 * routes and frame id references unchanged.
 */
function resolveReference(value: unknown, pointer: string, resolve: ResolveRelativeId): unknown {
  if (typeof value === 'string') {
    return resolve(value, pointer);
  }
  if (isRecord(value) && typeof value.route === 'string') {
    value.route = resolve(value.route, `${pointer}/route`);
  }
  return value;
}

/**
 * Resolves the path that a link arm names, given as a string or as the object
 * field `field`. `resolve` maps the authored value to its resolved value.
 */
function resolveArm(value: unknown, field: string, resolve: (value: string) => string): unknown {
  if (typeof value === 'string') {
    return resolve(value);
  }
  if (isRecord(value) && typeof value[field] === 'string') {
    value[field] = resolve(value[field]);
  }
  return value;
}

/** Resolves the path part of an entry ref, `<path>#<name>`. Any other value stays unchanged. */
function resolveEntryRef(ref: string, resolve: (path: string) => string): string {
  const parsed = parseEntryRef(ref);
  return parsed === null ? ref : `${resolve(parsed.path)}#${parsed.name}`;
}

/**
 * Resolves the route of a `route` property and the file path of a `file` or
 * `ref` property. Expression values stay unchanged.
 */
function resolveLinkTarget(
  value: Record<string, unknown>,
  pointer: string,
  resolve: LinkReferenceResolvers,
): void {
  if ('route' in value) {
    value.route = resolveReference(value.route, `${pointer}/route`, resolve.route);
  }
  if ('file' in value) {
    value.file = resolveArm(value.file, 'path', resolve.path);
  }
  if ('ref' in value) {
    value.ref = resolveArm(value.ref, 'ref', (ref) => resolveEntryRef(ref, resolve.path));
  }
}

/**
 * Resolves relative routes in `@block/frame`, in the `frame` of
 * `@block/context`, and in the link targets that `linkTargetsOf` yields, and
 * relative file paths in the `file` and `ref` arms of those links. Leaves
 * expression values unchanged.
 */
export function resolveBlockFrameReferences(
  obj: Record<string, unknown>,
  pointer: string,
  resolve: LinkReferenceResolvers,
): void {
  for (const key of Object.keys(obj)) {
    const blockPointer = `${pointer}/${escapePointerSegment(key)}`;
    const props = obj[key];
    if (key === '@block/frame') {
      obj[key] = resolveReference(props, blockPointer, resolve.route);
    } else if (key === '@block/context') {
      if (isRecord(props) && 'frame' in props) {
        props.frame = resolveReference(props.frame, `${blockPointer}/frame`, resolve.route);
      }
    } else {
      for (const link of linkTargetsOf(key, props, blockPointer)) {
        resolveLinkTarget(link.target, link.pointer, resolve);
      }
    }
  }
}

/**
 * Resolves a view's import keys while preserving their authored order. Reports
 * a key that resolves to an id already present in the view.
 */
function normalizeImports(
  imports: Record<string, unknown>,
  services: MaterializationServices,
): void {
  const entries = Object.entries(imports).map(([key, value]) => {
    const pointer = `${services.pointer}/${escapePointerSegment(key)}`;
    return { key, value, pointer, id: services.resolveRelativeId(key, pointer) };
  });
  if (entries.every(({ key, id }) => key === id)) {
    return;
  }
  for (const { key } of entries) {
    delete imports[key];
  }
  for (const { key, value, pointer, id } of entries) {
    if (id !== key && id in imports) {
      services.reportIssue({
        kind: 'frame_reference',
        message: `Import "${key}" names the frame "${id}", which this view already imports.`,
        pointer,
      });
      imports[key] = value;
      continue;
    }
    imports[id] = value;
    if (id !== key) {
      services.aliasPointer(pointer, `${services.pointer}/${escapePointerSegment(id)}`);
    }
  }
}

/**
 * A frame's `view`. Its sources hold SQL and declarations, no blocks or
 * expressions, so every child is data. Import keys resolve to frame ids.
 */
export const viewContext: AuthoredContext = declarationContext(
  {
    imports: mapContext(dataContext, normalizeImports),
  },
  { fallback: dataContext },
);
