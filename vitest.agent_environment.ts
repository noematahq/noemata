/** Removes `NOEMATA_AGENT_SESSION_ID` before Vitest starts test workers. */
export default function setup(): void {
  delete process.env.NOEMATA_AGENT_SESSION_ID;
}
