import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import type { Auth } from './types.ts';

/**
 * Signs the user out and opens the sign-in page on a 401 response, unless the
 * sign-in page is open or a sign-out is running. Signing out removes the
 * credentials from the session and clears the file contents that the tab
 * cached. Returns a function that ends the subscription.
 */
export function signOutOnUnauthorized(options: {
  /** Subscribes a listener to the 401 responses, e.g. `onUnauthorized`. */
  subscribe: (listener: () => void) => Unsubscribe;
  auth: Auth;
  onSignInPage: () => boolean;
  openSignIn: () => Promise<void>;
}): Unsubscribe {
  const { subscribe, auth, onSignInPage, openSignIn } = options;
  let signingOut = false;
  return subscribe(() => {
    if (signingOut || onSignInPage()) {
      return;
    }
    signingOut = true;
    // A failed sign-out still opens the sign-in page, where signing in replaces the session's credentials.
    void auth
      .logout()
      .catch(() => {})
      .then(openSignIn)
      .finally(() => {
        signingOut = false;
      });
  });
}
