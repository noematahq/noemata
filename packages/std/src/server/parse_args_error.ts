/**
 * Returns true when {@link err} is a Node.js `parseArgs` usage error, such as
 * an unknown option, missing value, or unexpected positional argument. Node
 * throws plain `TypeError`s with a distinguishing `code`.
 */
export function isParseArgsError(err: unknown): err is Error & { code: string } {
  return (
    err instanceof Error &&
    'code' in err &&
    typeof err.code === 'string' &&
    err.code.startsWith('ERR_PARSE_ARGS_')
  );
}
