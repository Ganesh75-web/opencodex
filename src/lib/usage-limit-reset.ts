/**
 * The date a Z.AI plan limit ends, told to the person who hit it.
 *
 * A spent GLM Coding Plan window answers 429 with
 * `Usage limit reached for 5 hour. Your limit will reset at 2026-12-25 21:04:55`. Client error text
 * is written by this proxy (src/lib/upstream-condition.ts), so callers only saw "rate limit reached;
 * retry later" and kept retrying a limit that was hours from ending. Only the window length and the
 * instant are read here; no provider bytes reach the client.
 *
 * Presentation only: key rotation and cooldowns keep their own parser (src/providers/key-failover.ts).
 */
const ZAI_HOSTS: ReadonlySet<string> = new Set(["api.z.ai", "open.bigmodel.cn"]);
const LIMIT = /\bUsage limit reached for (\d{1,3}) (hour|day|week|month)s?\b[^]{0,80}?\breset at (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?![\d:.Z+-])/i;
const SCAN_CHARS = 4096;
/** Z.AI writes the instant in Beijing time, without an offset (matched against its quota API). */
const ZAI_OFFSET_MS = 8 * 60 * 60_000;
/** A monthly window plus slack; anything later is not a reset this plan can have. */
const MAX_AHEAD_MS = 32 * 24 * 60 * 60_000;

export interface UsageLimitReset { window: string; at: number }

export function zaiUsageLimitReset(baseUrl: string | undefined, message: string, now = Date.now()): UsageLimitReset | undefined {
  let host: string;
  try { host = new URL(baseUrl ?? "").hostname; } catch { return undefined; }
  if (!ZAI_HOSTS.has(host)) return undefined;
  const match = LIMIT.exec(message.slice(0, SCAN_CHARS));
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(3).map(Number) as [number, number, number, number, number, number];
  const wall = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // Date.UTC rolls 02-30 or 25:00 over to another day instead of rejecting it.
  if (wall.getUTCMonth() !== month - 1 || wall.getUTCDate() !== day || wall.getUTCHours() !== hour) return undefined;
  const at = wall.getTime() - ZAI_OFFSET_MS;
  if (at <= now || at > now + MAX_AHEAD_MS) return undefined;
  return { window: `${Number(match[1])}-${match[2]!.toLowerCase()}`, at };
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** One sentence in the proxy host's local time, which is the reader's for a loopback proxy. */
export function usageLimitResetMessage(reset: UsageLimitReset, now = Date.now()): string {
  const at = new Date(reset.at);
  const sameDay = at.toDateString() === new Date(now).toDateString();
  const day = sameDay ? "" : `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} `;
  const minutes = Math.max(1, Math.ceil((reset.at - now) / 60_000));
  const wait = minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `The provider's ${reset.window} usage limit is used up. It resets at ${day}${pad(at.getHours())}:${pad(at.getMinutes())} (in ${wait}); retrying before then will fail.`;
}
