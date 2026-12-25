let lastTurn: Promise<unknown> = Promise.resolve();

/**
 * Reading where the pet's window is and moving it belong together: each such step
 * waits until the one before has arrived. Otherwise a hand that takes hold could
 * start from a place that the window is just leaving.
 */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(work);
  lastTurn = turn.catch(() => {});
  return turn;
}
