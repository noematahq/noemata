// Stands in for the agent read process in tests. It answers each read from
// `reads.json` in the agent's directory, and appends the name of the read to
// `reads.log` there.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { AgentReadRequest, AgentReadResults } from '../agent_read_protocol.ts';

const request: AgentReadRequest = JSON.parse(await text(process.stdin));
const name = Object.keys(request.read)[0] as keyof AgentReadResults;
const results: Partial<AgentReadResults> = JSON.parse(
  readFileSync(join(request.cwd, 'reads.json'), 'utf8'),
);
writeFileSync(join(request.cwd, 'last-read.json'), JSON.stringify(request));
appendFileSync(join(request.cwd, 'reads.log'), `${name}\n`);
process.stdout.write(JSON.stringify({ ok: { value: results[name] } }));
