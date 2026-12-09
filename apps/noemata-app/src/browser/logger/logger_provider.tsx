import type { Logger } from '@noemata/telemetry/logger';
import { LoggerContext } from './logger_provider_context.tsx';

export function LoggerProvider({
  children,
  logger,
}: {
  children: React.ReactElement;
  logger: Logger;
}) {
  return <LoggerContext.Provider value={logger}>{children}</LoggerContext.Provider>;
}
