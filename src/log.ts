// Error logging without personal data. Workers Logs keep these messages for a few days; they must never hold
// names, email addresses, IP addresses or tokens, so only the error's kind and a cleaned-up message are written.

const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{24,}\b/g;

/** A message safe to log: email addresses and long tokens removed, and kept short. */
export function clean(text: unknown): string {
  return String(text ?? "").replace(EMAIL, "[email]").replace(LONG_TOKEN, "[token]").slice(0, 300);
}

export function logError(label: string, err: unknown) {
  const e = err instanceof Error ? err : null;
  console.error(label, e ? `${e.name}: ${clean(e.message)}` : clean(err));
}
