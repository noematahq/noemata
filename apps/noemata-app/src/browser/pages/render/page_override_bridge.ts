import {
  RENDER_PAGE_OVERRIDE_PROPERTY,
  RENDER_PAGE_OVERRIDE_SETTER_PROPERTY,
} from '../../../shared/render/render_state.ts';

export interface InjectedPageOverride {
  /** Whether the driver supplied a value; `encoded` absent means clear the override. */
  supplied: boolean;
  encoded: string | undefined;
}

export type PageOverrideSetter = (encoded: string | null) => void;

const NOT_SUPPLIED: InjectedPageOverride = { supplied: false, encoded: undefined };

/** Read the value a CDP new-document script installed before the app mounted. */
export function readInjectedPageOverride(): InjectedPageOverride {
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(globals, RENDER_PAGE_OVERRIDE_PROPERTY)) {
    return NOT_SUPPLIED;
  }
  const value = globals[RENDER_PAGE_OVERRIDE_PROPERTY];
  if (value === null) {
    return { supplied: true, encoded: undefined };
  }
  return typeof value === 'string' ? { supplied: true, encoded: value } : NOT_SUPPLIED;
}

/** Expose the live-update entry point for a CDP session attached to this document. */
export function installPageOverrideSetter(setter: PageOverrideSetter): () => void {
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY] = setter;
  return () => {
    if (globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY] === setter) {
      Reflect.deleteProperty(globals, RENDER_PAGE_OVERRIDE_SETTER_PROPERTY);
    }
  };
}
