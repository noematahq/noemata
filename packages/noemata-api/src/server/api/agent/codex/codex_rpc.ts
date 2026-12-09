import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import packageJSON from '@noemata/noemata-api/package.json' with { type: 'json' };
import { onAbort, withDeadline, abortError } from '@noemata/std/abort.ts';
import { CodexError } from './codex_errors.ts';

export interface CodexNotification {
  method: string;
  params: Record<string, unknown>;
}

/** Owns one stdio app-server connection. The caller closes it after its operation. */
export class CodexRPC {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #lines: Interface;
  readonly #pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  readonly #listeners = new Set<(message: CodexNotification) => void>();
  readonly #exited: Promise<void>;
  readonly #stopListening: () => void;
  #failure: Error | null = null;
  #sequence = 0;
  #stderr = '';

  constructor(executable: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
    signal.throwIfAborted();
    this.#child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#exited = new Promise((resolve) => {
      this.#child.once('close', (code) => {
        this.#fail(new CodexError(`Codex app-server exited (${code}): ${this.#stderr.trim()}`));
        resolve();
      });
    });
    this.#child.on('error', (cause) =>
      this.#fail(new CodexError('Could not start Codex app-server', { cause })),
    );
    this.#child.stdin.on('error', (error) => this.#fail(error));
    this.#child.stderr.on('data', (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-8192);
    });
    this.#lines = createInterface({ input: this.#child.stdout });
    this.#lines.on('line', (line) => {
      try {
        this.#receive(JSON.parse(line));
      } catch (cause) {
        this.#fail(new CodexError('Invalid Codex app-server message', { cause }));
      }
    });
    this.#stopListening = onAbort(signal, () => this.#fail(abortError()));
  }

  #fail(error: Error): void {
    if (this.#failure) {
      return;
    }
    this.#failure = error;
    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }
    this.#pending.clear();
    for (const listener of this.#listeners) {
      listener({ method: 'connection/failed', params: { message: error.message } });
    }
  }

  #send(message: unknown): void {
    if (this.#failure) {
      throw this.#failure;
    }
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #receive(message: Record<string, unknown>): void {
    if (typeof message.method !== 'string') {
      if (typeof message.id !== 'number') {
        return;
      }
      const pending = this.#pending.get(message.id);
      if (message.error) {
        pending?.reject(new CodexError(JSON.stringify(message.error)));
      } else {
        pending?.resolve(message.result);
      }
      return;
    }
    if ('id' in message) {
      const refusals: Record<string, unknown> = {
        'item/commandExecution/requestApproval': { decision: 'decline' },
        'item/fileChange/requestApproval': { decision: 'decline' },
        'item/tool/requestUserInput': { answers: {} },
        'mcpServer/elicitation/request': { action: 'decline', content: null },
        'item/permissions/requestApproval': { permissions: {}, scope: 'turn' },
      };
      const result = refusals[message.method];
      this.#send(
        result
          ? { id: message.id, result }
          : {
              id: message.id,
              error: {
                code: -32601,
                message: 'This interaction is unavailable in the Noemata panel',
              },
            },
      );
    }
    const params = message.params;
    if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
      for (const listener of this.#listeners) {
        listener({ method: message.method, params: params as Record<string, unknown> });
      }
    }
  }

  subscribe(listener: (message: CodexNotification) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Protocol responses are typed at this JSON boundary against the app-server wire contract. */
  async request<T>(method: string, params: unknown, signal: AbortSignal): Promise<T> {
    return withDeadline(signal, 30_000, async (deadline) => {
      deadline.throwIfAborted();
      const id = ++this.#sequence;
      const response = Promise.withResolvers<unknown>();
      this.#pending.set(id, response);
      const stop = onAbort(deadline, () => response.reject(abortError()));
      try {
        this.#send({ id, method, params });
        return (await response.promise) as T;
      } finally {
        stop();
        this.#pending.delete(id);
      }
    });
  }

  async initialize(signal: AbortSignal): Promise<void> {
    await this.request(
      'initialize',
      {
        clientInfo: { name: 'noemata', title: 'Noemata', version: packageJSON.version },
        capabilities: { experimentalApi: true },
      },
      signal,
    );
    this.#send({ method: 'initialized', params: {} });
  }

  async close(): Promise<void> {
    this.#stopListening();
    this.#fail(new CodexError('Codex connection closed'));
    this.#child.stdin.end();
    const kill = (signal: NodeJS.Signals) => {
      if (this.#child.exitCode === null && this.#child.signalCode === null && this.#child.pid) {
        try {
          process.kill(-this.#child.pid, signal);
        } catch {
          /* The process has already exited. */
        }
      }
    };
    const term = setTimeout(() => kill('SIGTERM'), 1000);
    const hard = setTimeout(() => kill('SIGKILL'), 2000);
    try {
      await this.#exited;
    } finally {
      clearTimeout(term);
      clearTimeout(hard);
      this.#lines.close();
    }
  }
}
