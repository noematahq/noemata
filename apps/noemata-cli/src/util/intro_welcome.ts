import * as clack from '@clack/prompts';

/** First-run greeting that opens the interactive setup flow. */
const WELCOME_MESSAGE = '🔭 Noemata - Agent-native Observability';

let shown = false;

/**
 * Open the clack prompt box with the Noemata welcome banner — exactly once per
 * process. Both project resolution (which may prompt `No project found…`) and
 * the config wizard call this, so the banner reliably precedes whichever
 * interactive step runs first without ever rendering two intro boxes.
 */
export function introWelcome(): void {
  if (shown) {
    return;
  }
  shown = true;
  clack.intro(WELCOME_MESSAGE);
}
