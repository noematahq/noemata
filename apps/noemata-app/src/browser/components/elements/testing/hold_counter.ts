/** A `holdStable` stand-in for tests, with the number of holds still open. */
export interface HoldCounter {
  holdStable: () => () => void;
  readonly open: number;
}

/** Creates a {@link HoldCounter} with no open holds. */
export function holdCounter(): HoldCounter {
  let open = 0;
  return {
    holdStable: () => {
      open += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          open -= 1;
        }
      };
    },
    // eslint-disable-next-line @noemata/eslint-plugin/no-object-literal-accessor -- a test helper
    get open() {
      return open;
    },
  };
}
