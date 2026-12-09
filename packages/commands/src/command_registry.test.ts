import { afterEach, describe, expect, it, vi } from 'vitest';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import { Table } from '@noemata/table/table.ts';
import type { CommandSpec } from './command.ts';
import {
  CommandAlreadyRegisteredError,
  CommandRequestError,
  InvalidCommandNameError,
} from './command_errors.ts';
import { CommandRegistry, type CommandRunContext } from './command_registry.ts';
import { commandKey, type CommandName } from './command_name.ts';
import type { CommandRequest } from './command_request.ts';
import { createNonInteractiveCommandIO } from './non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from './silent_command_output.ts';

vi.mock(import('@noemata/tinyschema'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, createValidatorFromSchema: vi.fn(original.createValidatorFromSchema) };
});

const GREET_SPEC: CommandSpec<'greet', { name: string }, { greeting: string }> = {
  name: 'greet',
  title: 'Greet',
  description: 'Greets someone.',
  help: () => 'Greets the person that --name names.',
  options: ts.robject({ name: ts.string() }, { additionalProperties: false }),
  json: ts.robject({ greeting: ts.string() }),
};

const PING_SPEC: CommandSpec<'ping', Record<string, never>, { pong: boolean }> = {
  name: 'ping',
  title: 'Ping',
  description: 'Answers.',
  help: () => 'Answers with a pong.',
  options: ts.object({}, { additionalProperties: false }),
  json: ts.robject({ pong: ts.boolean() }),
};

function createGroupSpec<const N extends CommandName>(
  name: N,
): CommandSpec<N, Record<string, never>, string> {
  return {
    name,
    title: commandKey(name),
    description: `Runs ${commandKey(name)}.`,
    help: () => `Help for ${commandKey(name)}.`,
    options: ts.object({}, { additionalProperties: false }),
    json: ts.string(),
  };
}

function createGroupFactory(name: CommandName) {
  return async () => ({ json: async () => commandKey(name) });
}

const lifetimes: AbortController[] = [];
afterEach(() => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
});

function createContext(): CommandRunContext & { logs: string[]; events: unknown[] } {
  const logs: string[] = [];
  const events: unknown[] = [];
  const lifetime = new AbortController();
  lifetimes.push(lifetime);
  return {
    logs,
    events,
    host: null,
    emit: (event) => events.push(event),
    io: createNonInteractiveCommandIO(
      {
        ...SILENT_COMMAND_OUTPUT,
        log: (level, message) => logs.push(`${level}: ${message}`),
      },
      lifetime.signal,
    ),
    signal: lifetime.signal,
  };
}

function createRegistry() {
  const greetFactory = vi.fn(async () => {
    return {
      json: async ({ args, io }: { args: { name: string }; io: CommandRunContext['io'] }) => {
        io.log('info', `greeting ${args.name}`);
        return { greeting: `Hello, ${args.name}` };
      },
    };
  });
  const registry = new CommandRegistry()
    .registerCommand(GREET_SPEC, greetFactory)
    .registerCommand(PING_SPEC, async () => ({ json: async () => ({ pong: true }) }));
  return { registry, greetFactory };
}

describe('CommandRegistry', () => {
  it('runs a command by name with typed arguments and result', async () => {
    const { registry } = createRegistry();
    const context = createContext();

    const result = await registry.run('greet', 'json', { name: 'Ada' }, context);

    expect(result.greeting).toBe('Hello, Ada');
    expect(context.logs).toEqual(['info: greeting Ada']);
  });

  it('runs only the function of the requested format', async () => {
    const COUNT_SPEC: CommandSpec<
      'count',
      Record<string, never>,
      { count: number },
      never,
      true
    > = {
      name: 'count',
      title: 'Count',
      description: 'Counts rows.',
      help: () => 'Counts rows.',
      options: ts.object({}, { additionalProperties: false }),
      json: ts.robject({ count: ts.number() }),
      arrow: true,
    };
    const calls: string[] = [];
    const registry = new CommandRegistry().registerCommand(COUNT_SPEC, async () => ({
      json: async () => {
        calls.push('json');
        return { count: 2 };
      },
      arrow: async () => {
        calls.push('arrow');
        return Table.fromArrays({ n: [1, 2] });
      },
    }));

    const table = await registry.run('count', 'arrow', {}, createContext());
    const json = await registry.run('count', 'json', {}, createContext());

    expect({ rows: [...table].map((row) => ({ ...row })), json, calls }).toEqual({
      rows: [{ n: 1 }, { n: 2 }],
      json: { count: 2 },
      calls: ['arrow', 'json'],
    });
    expect(registry.toJSONSchema().commands.count?.arrow).toBe(true);
  });

  it('rejects a format that the command does not return before it loads the implementation', async () => {
    const { registry, greetFactory } = createRegistry();

    const error = await registry
      .runRequest({ greet: { name: 'Ada' } }, 'arrow', createContext())
      .catch((e: unknown) => e);

    expect({ rejected: CommandRequestError.is(error), message: (error as Error).message }).toEqual({
      rejected: true,
      message: '"greet" has no arrow result',
    });
    expect(greetFactory).not.toHaveBeenCalled();
  });

  it('calls the factory on the first run and once across runs', async () => {
    const { registry, greetFactory } = createRegistry();
    expect(greetFactory).not.toHaveBeenCalled();

    await registry.run('greet', 'json', { name: 'Ada' }, createContext());
    await registry.run('greet', 'json', { name: 'Grace' }, createContext());

    expect(greetFactory).toHaveBeenCalledTimes(1);
  });

  it('calls the factory again after it rejected', async () => {
    const factory = vi
      .fn<() => Promise<{ json: () => Promise<{ pong: boolean }> }>>()
      .mockRejectedValueOnce(new Error('chunk failed to load'))
      .mockResolvedValue({ json: async () => ({ pong: true }) });
    const registry = new CommandRegistry().registerCommand(PING_SPEC, factory);

    await expect(registry.run('ping', 'json', {}, createContext())).rejects.toThrow(
      'chunk failed to load',
    );
    await expect(registry.run('ping', 'json', {}, createContext())).resolves.toEqual({
      pong: true,
    });
  });

  it('runs the command that a request names', async () => {
    const { registry } = createRegistry();
    const request: CommandRequest<{
      greet: { options: { name: string }; results: { json: unknown } };
    }> = { greet: { name: 'Ada' } };

    await expect(registry.runRequest(request, 'json', createContext())).resolves.toEqual({
      greeting: 'Hello, Ada',
    });
  });

  it.each([
    ['an unknown command', { publish: {} }],
    ['two commands', { greet: { name: 'Ada' }, ping: {} }],
    ['no command', {}],
    ['a value that is not an object', null],
  ])('rejects a request with %s', async (_label, request) => {
    const { registry, greetFactory } = createRegistry();

    const error = await registry
      .runRequest(request, 'json', createContext())
      .catch((e: unknown) => e);

    expect(CommandRequestError.is(error)).toBe(true);
    expect(greetFactory).not.toHaveBeenCalled();
  });

  it('rejects arguments that do not match the options before it loads the implementation', async () => {
    const { registry, greetFactory } = createRegistry();

    const error = await registry
      .runRequest({ greet: { name: 1 } }, 'json', createContext())
      .catch((e: unknown) => e);

    expect(CommandRequestError.is(error)).toBe(true);
    expect(greetFactory).not.toHaveBeenCalled();
  });

  it('refuses a second command with the same name', () => {
    const { registry } = createRegistry();

    expect(() =>
      registry.registerCommand(PING_SPEC, async () => ({ json: async () => ({ pong: true }) })),
    ).toThrow(CommandAlreadyRegisteredError);
  });

  it('returns the spec and the help text of a registered command', () => {
    const { registry } = createRegistry();

    expect(registry.get('greet')).toBe(GREET_SPEC);
    expect(registry.get('greet')?.help()).toBe('Greets the person that --name names.');
    expect(registry.get('publish')).toBeUndefined();
  });

  describe('with commands in a group', () => {
    function createGroupRegistry() {
      return new CommandRegistry()
        .registerCommand(createGroupSpec('secret'), createGroupFactory('secret'))
        .registerCommand(
          createGroupSpec(['secret', 'list']),
          createGroupFactory(['secret', 'list']),
        )
        .registerCommand(createGroupSpec(['secret', 'add']), createGroupFactory(['secret', 'add']))
        .registerCommand(PING_SPEC, async () => ({ json: async () => ({ pong: true }) }));
    }

    it('runs each command of the group by its own key', async () => {
      const registry = createGroupRegistry();

      const results = await Promise.all([
        registry.run('secret', 'json', {}, createContext()),
        registry.run('secret/list', 'json', {}, createContext()),
        registry.runRequest({ 'secret/add': {} }, 'json', createContext()),
      ]);

      expect(results).toEqual(['secret', 'secret/list', 'secret/add']);
    });

    it('returns the spec for a name given as a word or a path', () => {
      const registry = createGroupRegistry();

      expect([
        registry.get('secret')?.name,
        registry.get(['secret', 'list'])?.name,
        registry.get(['secret', 'remove'])?.name,
      ]).toEqual(['secret', ['secret', 'list'], undefined]);
    });

    it('resolves the leading words of a command line to the command with the most words', () => {
      const registry = createGroupRegistry();

      const resolved = [
        ['secret', 'list', '--json'],
        ['secret', 'add'],
        ['secret'],
        ['secret', 'remove'],
        ['secret', '--json', 'list'],
        ['ping', 'secret', 'list'],
        ['list'],
        ['--help'],
        [],
      ].map((words) => {
        const command = registry.resolve(words);
        return command ? { name: command.spec.name, rest: command.rest } : null;
      });

      expect(resolved).toEqual([
        { name: ['secret', 'list'], rest: ['--json'] },
        { name: ['secret', 'add'], rest: [] },
        { name: 'secret', rest: [] },
        { name: 'secret', rest: ['remove'] },
        { name: 'secret', rest: ['--json', 'list'] },
        { name: 'ping', rest: ['secret', 'list'] },
        null,
        null,
        null,
      ]);
    });

    it('refuses a path that spells the name of a registered command', () => {
      const registry = createGroupRegistry();

      expect(() =>
        registry.registerCommand(createGroupSpec(['secret']), createGroupFactory(['secret'])),
      ).toThrow(CommandAlreadyRegisteredError);
    });

    it('names each command in the JSON Schema', () => {
      const { request, commands } = createGroupRegistry().toJSONSchema();

      expect({
        request: request.propertyNames,
        ids: Object.fromEntries(
          Object.entries(commands).map(([name, command]) => [name, command.options.$id]),
        ),
      }).toEqual({
        request: { type: 'string', enum: ['secret', 'secret/list', 'secret/add', 'ping'] },
        ids: {
          secret: 'secret_options',
          'secret/list': 'secret.list_options',
          'secret/add': 'secret.add_options',
          ping: 'ping_options',
        },
      });
    });
  });

  it.each<[CommandName]>([
    ['Secret'],
    ['secret list'],
    ['secret-list'],
    ['secret/list'],
    [''],
    [[]],
    [['secret', '']],
    [['secret', 'list all']],
  ])('refuses the name %j', (name) => {
    expect(() =>
      new CommandRegistry().registerCommand(createGroupSpec(name), createGroupFactory(name)),
    ).toThrow(InvalidCommandNameError);
  });

  it('compiles the validator of a command on its first run and once across runs', async () => {
    const { registry } = createRegistry();
    const compile = vi.mocked(createValidatorFromSchema);
    compile.mockClear();

    registry.get('greet');
    expect(compile).not.toHaveBeenCalled();

    await registry.run('greet', 'json', { name: 'Ada' }, createContext());
    await registry.run('greet', 'json', { name: 'Grace' }, createContext());

    expect(compile.mock.calls).toEqual([[GREET_SPEC.options]]);
  });

  it('passes the host dependencies of a run to the command', async () => {
    const registry = new CommandRegistry<{}, { greeting: string }>().registerCommand(
      GREET_SPEC,
      async () => ({
        json: async ({ args, host }) => {
          const greeting = `${host.greeting}, ${args.name}!`;
          return { greeting };
        },
      }),
    );
    const result = await registry.run(
      'greet',
      'json',
      { name: 'Ada' },
      { ...createContext(), host: { greeting: 'Hello' } },
    );
    expect(result).toEqual({ greeting: 'Hello, Ada!' });
  });

  it('passes the events a command emits to the host, and exports their schema', async () => {
    const STEP_SPEC: CommandSpec<'step', Record<string, never>, null, { phase: string }> = {
      name: 'step',
      title: 'Step',
      description: 'Reports its phases.',
      help: () => 'Reports its phases.',
      options: ts.object({}, { additionalProperties: false }),
      json: ts.null(),
      events: ts.robject({ phase: ts.string() }),
    };
    const registry = new CommandRegistry().registerCommand(STEP_SPEC, async () => ({
      json: async ({ emit }) => {
        emit({ phase: 'validated' });
        return null;
      },
    }));
    const context = createContext();
    await registry.run('step', 'json', {}, context);
    expect({
      events: context.events,
      schema: registry.toJSONSchema().commands.step?.events?.$id,
    }).toEqual({ events: [{ phase: 'validated' }], schema: 'step_events' });
  });

  it('builds the JSON Schema once until a command is registered', () => {
    const { registry } = createRegistry();

    const first = registry.toJSONSchema();
    expect(registry.toJSONSchema()).toBe(first);

    const wider = registry.registerCommand(
      createGroupSpec(['secret', 'list']),
      createGroupFactory(['secret', 'list']),
    );
    expect(Object.keys(wider.toJSONSchema().commands)).toEqual(['greet', 'ping', 'secret/list']);
  });

  it('exports the request and each command as JSON Schema', () => {
    const { registry } = createRegistry();

    expect(registry.toJSONSchema()).toMatchInlineSnapshot(`
      {
        "commands": {
          "greet": {
            "arrow": false,
            "description": "Greets someone.",
            "events": null,
            "json": {
              "$defs": {},
              "$id": "greet_json",
              "properties": {
                "greeting": {
                  "suggestSortText": "0_greeting",
                  "type": "string",
                },
              },
              "required": [
                "greeting",
              ],
              "type": "object",
            },
            "options": {
              "$defs": {},
              "$id": "greet_options",
              "additionalProperties": false,
              "properties": {
                "name": {
                  "suggestSortText": "0_name",
                  "type": "string",
                },
              },
              "required": [
                "name",
              ],
              "type": "object",
            },
            "title": "Greet",
          },
          "ping": {
            "arrow": false,
            "description": "Answers.",
            "events": null,
            "json": {
              "$defs": {},
              "$id": "ping_json",
              "properties": {
                "pong": {
                  "suggestSortText": "0_pong",
                  "type": "boolean",
                },
              },
              "required": [
                "pong",
              ],
              "type": "object",
            },
            "options": {
              "$defs": {},
              "$id": "ping_options",
              "additionalProperties": false,
              "type": "object",
            },
            "title": "Ping",
          },
        },
        "request": {
          "$defs": {},
          "$id": "command_request",
          "dependentSchemas": {
            "greet": {
              "properties": {
                "greet": {
                  "additionalProperties": false,
                  "properties": {
                    "name": {
                      "suggestSortText": "0_name",
                      "type": "string",
                    },
                  },
                  "required": [
                    "name",
                  ],
                  "suggestSortText": "0_greet",
                  "type": "object",
                },
              },
              "required": [
                "greet",
              ],
              "type": "object",
            },
            "ping": {
              "properties": {
                "ping": {
                  "additionalProperties": false,
                  "suggestSortText": "0_ping",
                  "type": "object",
                },
              },
              "required": [
                "ping",
              ],
              "type": "object",
            },
          },
          "maxProperties": 1,
          "minProperties": 1,
          "propertyNames": {
            "enum": [
              "greet",
              "ping",
            ],
            "type": "string",
          },
          "type": "object",
        },
      }
    `);
  });
});
