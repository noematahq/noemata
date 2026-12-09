import { createToaster, type CreateToasterReturn } from '@chakra-ui/react';

/**
 * The shared toaster store. Lives apart from the {@link Toaster} component so
 * non-component modules can enqueue toasts without tripping Fast Refresh's
 * components-only-export rule. The explicit annotation keeps the emitted
 * declaration portable across the project-reference boundary (TS2742).
 */
export const toaster: CreateToasterReturn = createToaster({
  placement: 'bottom-end',
  pauseOnPageIdle: true,
});
