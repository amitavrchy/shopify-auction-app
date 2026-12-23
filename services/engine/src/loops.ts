export type Stop = () => Promise<void>;

/** Runs `work` again and again, never overlapping itself, and survives errors. */
export function loop(name: string, everyMs: number, work: () => Promise<unknown>): Stop {
  let stopped = false;
  let wake: () => void = () => {};
  const done = (async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        await work();
      } catch (error) {
        console.error(`[${name}]`, error instanceof Error ? error.message : error);
      }
      const wait = Math.max(0, everyMs - (Date.now() - started));
      if (!stopped) await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, wait); });
    }
  })();
  return () => {
    stopped = true;
    wake();
    return done;
  };
}
