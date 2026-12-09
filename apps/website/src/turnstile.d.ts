/** Minimal typing for the Cloudflare Turnstile browser global (the signup form). */
interface TurnstileApi {
  render(container: HTMLElement | string, options: TurnstileOptions): string;
  execute(widgetId: string): void;
  reset(widgetId?: string): void;
}

interface TurnstileOptions {
  sitekey: string;
  size?: 'normal' | 'compact' | 'flexible';
  appearance?: 'always' | 'execute' | 'interaction-only';
  execution?: 'render' | 'execute';
  callback?: (token: string) => void;
  'error-callback'?: () => void;
}

interface Window {
  turnstile?: TurnstileApi;
}
