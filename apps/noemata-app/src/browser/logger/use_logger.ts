import { useContext } from 'react';
import { LoggerContext } from './logger_provider_context.tsx';

export function useLogger() {
  const logger = useContext(LoggerContext);
  if (!logger) {
    throw new Error(`Expected LoggerContext to be defined, did you forget to use LoggerProvider?`);
  }
  return logger;
}
