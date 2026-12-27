/**
 * At most `max` of one kind of work at a time in this process; the rest wait
 * their turn, first come first served. A slot is given back however the work
 * ends, or after `holdMs` if it has not ended: work that hangs must not keep
 * everybody else waiting for good.
 */
export function createSlots(max: number, holdMs: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  const giveBack = () => {
    const next = waiting.shift();
    // Handed straight to the next in line, so `active` stays as it is.
    if (next) next();
    else active--;
  };
  return {
    async run<T>(work: () => Promise<T>): Promise<T> {
      if (active < max) active++;
      else await new Promise<void>((go) => waiting.push(go));
      let held = true;
      const release = () => { if (held) { held = false; giveBack(); } };
      const timer = setTimeout(release, holdMs);
      try {
        return await work();
      } finally {
        clearTimeout(timer);
        release();
      }
    },
    /** For tests. */
    state: () => ({ active, waiting: waiting.length }),
  };
}
