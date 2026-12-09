/**
 * Navigate to an href by simulating a click on a throwaway anchor.
 *
 * The click is picked up by the link interceptor, which routes through TanStack
 * Router — avoiding the full page reload that `window.location.href` would
 * cause. Shared by the command provider (shortcuts, programmatic `execute`) and
 * the palette (Enter on a link result) so every keyboard-driven command link
 * navigates through one path rather than poking at rendered DOM.
 */
export function navigateViaAnchor(href: string) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
