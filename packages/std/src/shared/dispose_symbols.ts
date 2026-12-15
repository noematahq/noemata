/**
 * Defines `Symbol.dispose` and `Symbol.asyncDispose` when the browser lacks
 * them. Browser entries must import this module before modules that define
 * classes with disposal methods.
 */
for (const name of ['dispose', 'asyncDispose'] as const) {
  if (Symbol[name] === undefined) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}
