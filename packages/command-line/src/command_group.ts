import type { CommandSpec } from '@noemata/commands/command.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { commandWords } from '@noemata/commands/command_name.ts';
import type { CommandRegistry } from '@noemata/commands/command_registry.ts';
import type { CommandTypes } from '@noemata/commands/command_request.ts';
import { ts } from '@noemata/tinyschema';
import type { CommandLineReporter } from './command_line_report.ts';
import { commandList } from './command_list.ts';

/** The options of a command group: the word after the group's name, when given. */
export interface CommandGroupOptions {
  command?: string;
}

/**
 * Registers a command named `group`, such as `workflow`, whose help lists the
 * registered commands that start with `group`. Running it fails with the same
 * list, so `noemata workflow` and `noemata workflow <unknown>` print the
 * group's commands and exit with 1. A command line resolves the longest
 * command name, so `noemata workflow list` still runs `workflow list`.
 */
export function registerCommandGroup<C extends CommandTypes, H, N extends string>(
  registry: CommandRegistry<C, H>,
  group: { name: N; title: string; description: string },
) {
  const usage = () => {
    const commands = registry.specs().filter((spec) => {
      const words = commandWords(spec.name);
      return words.length > 1 && words[0] === group.name;
    });
    return [
      `Usage: noemata ${group.name} <command>`,
      '',
      'Commands:',
      ...commandList(commands),
      '',
      `Run \`noemata ${group.name} <command> --help\` for the help of a command.`,
    ].join('\n');
  };
  const spec: CommandSpec<N, CommandGroupOptions, null> = {
    name: group.name,
    title: group.title,
    description: group.description,
    help: usage,
    cli: { positionals: ['command'] },
    options: ts.object({ command: ts.string() }, { additionalProperties: false }),
    json: ts.null(),
  };
  return registry.registerCommand(spec, async () => ({
    json: async ({ args }) => {
      throw new CommandRequestError(
        args.command === undefined
          ? usage()
          : `Unknown ${group.name} command: ${args.command}\n\n${usage()}`,
      );
    },
  }));
}

/**
 * The reporter required for a command registered by {@link registerCommandGroup}.
 * The group command always throws before reporting.
 */
export const reportCommandGroup: CommandLineReporter<CommandGroupOptions, null> = () => ({
  summary: '',
  exitCode: 1,
});
