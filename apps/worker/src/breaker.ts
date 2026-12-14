// A circuit breaker for the AI, like the one in a fuse box. When the AI fails again
// and again, more calls only burn the jobs' attempts. So after a few failures in a row
// the breaker opens: for a while nobody calls the AI, and jobs come back later.
// Each worker process has its own breaker, and that's fine: each one stops on its own.
export type Breaker = {
  // true while the AI is resting: the job should come back later instead of calling it
  isOpen(): boolean;
  // Runs one AI call and counts how it went. The answer or the error comes back unchanged.
  call<T>(work: () => Promise<T>): Promise<T>;
};

export function createBreaker(options: {
  failuresToOpen: number;
  pauseMs: number;
  now?: () => number; // tests give a fake clock, so they don't wait a real minute
}): Breaker {
  const { failuresToOpen, pauseMs, now = Date.now } = options;
  let failures = 0; // failures in a row
  let openUntil = 0;

  return {
    isOpen: () => now() < openUntil,

    async call(work) {
      try {
        const result = await work();
        // An answer, even "I can't read this photo", means the AI works
        failures = 0;
        return result;
      } catch (error) {
        failures += 1;
        // I don't reset the count here. After the pause the next call is a test:
        // one more failure opens the breaker again at once, one success closes it.
        if (failures >= failuresToOpen) openUntil = now() + pauseMs;
        throw error;
      }
    },
  };
}