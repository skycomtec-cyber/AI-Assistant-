// Split a command into argv without invoking a shell. Rejects shell operators so a
// command cannot chain, redirect, or expand into something the user did not type.
export function parseCommand(input: string): string[] | null {
  const s = String(input ?? '').trim();
  if (!s || /[;&|<>`$\r\n]/.test(s)) return null;
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (quote) return null;
  if (cur) out.push(cur);
  return out.length ? out : null;
}