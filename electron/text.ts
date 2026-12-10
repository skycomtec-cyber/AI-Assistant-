/** IPC argument guard: returns a string within `max` characters, or null. */
export const str = (v: unknown, max = 4096): string | null =>
  typeof v === 'string' && v.length <= max ? v : null;
