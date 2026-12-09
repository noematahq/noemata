import { text } from 'node:stream/consumers';
import type { AgentReadRequest, AgentReadResponse } from './agent_read_protocol.ts';

/** Reads one request from stdin, writes its result to stdout, and exits. */
async function read(request: AgentReadRequest, signal: AbortSignal): Promise<unknown> {
  const { createAgentDriver } = await import('./create_agent_driver.ts');
  const agent = {
    projectDir: request.project_dir,
    config: { executable_path: request.executable_path ?? undefined },
    cwd: request.cwd,
  };
  const driver = createAgentDriver(
    request.provider === 'codex'
      ? { provider: 'codex', ...agent }
      : request.provider === 'pi'
        ? { ...agent, provider: 'pi', config: {} }
        : { provider: 'claude_code', ...agent },
  );
  if ('list_models' in request.read) {
    return driver.listModels(signal);
  }
  if ('check_login' in request.read) {
    return driver.checkLogin(signal);
  }
  if ('list_sessions' in request.read) {
    return driver.listSessions(signal);
  }
  if ('rename_session' in request.read) {
    const { session_id, title } = request.read.rename_session;
    return driver.renameSession(session_id, title, signal);
  }
  if ('delete_session' in request.read) {
    await driver.deleteSession(request.read.delete_session.session_id, signal);
    return null;
  }
  return driver.getSessionHistory(request.read.get_session_history.session_id, signal);
}

// The server ends a read whose request was aborted with SIGTERM.
const terminated = new AbortController();
process.once('SIGTERM', () => terminated.abort());

if (process.argv[2] === 'pi-turn') {
  const { runPiTurn } = await import('./pi/pi_turn_worker.ts');
  await runPiTurn(terminated.signal);
} else if (process.argv[2] === 'codex-turn') {
  const { runCodexTurn } = await import('./codex/codex_turn_worker.ts');
  await runCodexTurn(terminated.signal);
} else {
  let response: AgentReadResponse;
  try {
    const request: AgentReadRequest = JSON.parse(await text(process.stdin));
    response = { ok: { value: await read(request, terminated.signal) } };
  } catch (error) {
    response = { error: { message: error instanceof Error ? error.message : String(error) } };
  }
  process.stdout.write(JSON.stringify(response), () => {
    process.exit('error' in response ? 1 : 0);
  });
}
