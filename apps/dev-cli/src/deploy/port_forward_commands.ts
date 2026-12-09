/** The subcommands `pnpm port-forward` accepts, in the order the usage line lists them. */
const PORT_FORWARD_COMMANDS = ['up', 'down', 'restart', 'status'] as const;

/**
 * The command the controller spawns the detached supervisor with. It is not part of
 * `PORT_FORWARD_COMMANDS` because it is never typed by hand.
 */
export const INTERNAL_PORT_FORWARD_COMMAND = '__port-forward-daemon';

export type PortForwardCommand =
  (typeof PORT_FORWARD_COMMANDS)[number] | typeof INTERNAL_PORT_FORWARD_COMMAND;

const USAGE = `Usage: pnpm port-forward <${PORT_FORWARD_COMMANDS.join('|')}>`;

/**
 * Resolves the subcommand from the positional arguments. An unknown or extra positional
 * exits with the usage line; ignoring one lets a mistyped command run `up` while reading
 * as something else.
 */
export function parsePortForwardCommand(positionals: readonly string[]): PortForwardCommand {
  const [command, ...rest] = positionals;
  if (command === undefined) {
    throw new Error(`Missing command. ${USAGE}`);
  }
  if (
    command !== INTERNAL_PORT_FORWARD_COMMAND &&
    !(PORT_FORWARD_COMMANDS as readonly string[]).includes(command)
  ) {
    throw new Error(`Unknown command "${command}". ${USAGE}`);
  }
  if (rest.length > 0) {
    throw new Error(`Unexpected argument "${rest[0]}". ${USAGE}`);
  }
  return command as PortForwardCommand;
}
