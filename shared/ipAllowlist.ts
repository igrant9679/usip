/**
 * Settings → Security → IP allowlist: parsing and matching, shared by the
 * server gate (`_core/workspace.ts`) and the form that edits the list, so the
 * page can never accept an entry the gate reads differently.
 *
 * Entries are single addresses or CIDR ranges, IPv4 or IPv6:
 *   203.0.113.42   203.0.113.0/24   2001:db8::1   2001:db8::/32
 *
 * An IPv4 address that arrives in IPv6 clothing (`::ffff:203.0.113.42`, how
 * Node reports a v4 caller on a dual-stack socket) is matched as the IPv4
 * address it is, so a list written in plain IPv4 still matches it.
 */

type Parsed = { v: 4 | 6; n: bigint };
type Range = { v: 4 | 6; base: bigint; bits: number };

const B0 = BigInt(0);
const B1 = BigInt(1);

function parseV4(s: string): bigint | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let n = B0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const x = Number(p);
    if (x > 255) return null;
    // No leading zeros: "010" is octal to some parsers and decimal to others.
    if (p.length > 1 && p.startsWith("0")) return null;
    n = (n << BigInt(8)) | BigInt(x);
  }
  return n;
}

function parseV6(s: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(s)) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const words = (half: string): number[] | null => {
    if (half === "") return [];
    const out: number[] = [];
    const parts = half.split(":");
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      // A dotted IPv4 tail is two 16-bit words.
      if (i === parts.length - 1 && p.includes(".")) {
        const v4 = parseV4(p);
        if (v4 === null) return null;
        out.push(Number(v4 >> BigInt(16)), Number(v4 & BigInt(0xffff)));
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };
  const head = words(halves[0]);
  const tail = halves.length === 2 ? words(halves[1]) : [];
  if (!head || !tail) return null;
  let all: number[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    all = [...head, ...new Array(fill).fill(0), ...tail];
  } else {
    all = head;
  }
  if (all.length !== 8) return null;
  let n = B0;
  for (const w of all) n = (n << BigInt(16)) | BigInt(w);
  return n;
}

const V4_MAPPED_PREFIX = BigInt(0xffff) << BigInt(32);
const V4_MAPPED_MASK = ((B1 << BigInt(96)) - B1) << BigInt(32);

/** An address as the gate compares it, or null if it is not one. */
export function parseIp(raw: string): Parsed | null {
  let s = String(raw ?? "").trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s) return null;
  if (!s.includes(":")) {
    const n = parseV4(s);
    return n === null ? null : { v: 4, n };
  }
  const n = parseV6(s);
  if (n === null) return null;
  // ::ffff:a.b.c.d is an IPv4 caller.
  if ((n & V4_MAPPED_MASK) === V4_MAPPED_PREFIX) return { v: 4, n: n & BigInt(0xffffffff) };
  return { v: 6, n };
}

/** One allowlist line as a range, or null if the gate could not read it. */
export function parseAllowlistEntry(raw: string): Range | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const slash = s.indexOf("/");
  const addr = slash >= 0 ? s.slice(0, slash) : s;
  const ip = parseIp(addr);
  if (!ip) return null;
  // A v4-mapped address written with a v6 prefix length is not worth
  // guessing at: refuse it rather than match the wrong range.
  if (slash >= 0 && addr.includes(":") && ip.v === 4) return null;
  const max = ip.v === 4 ? 32 : 128;
  let bits = max;
  if (slash >= 0) {
    const b = s.slice(slash + 1);
    if (!/^\d{1,3}$/.test(b)) return null;
    bits = Number(b);
    if (bits > max) return null;
  }
  const hostBits = BigInt(max - bits);
  const base = (ip.n >> hostBits) << hostBits;
  return { v: ip.v, base, bits };
}

/** The lines the gate could not read, as typed. Blank lines are ignored. */
export function invalidAllowlistEntries(entries: readonly string[]): string[] {
  return entries.map((e) => String(e ?? "").trim()).filter((e) => e && !parseAllowlistEntry(e));
}

/** Trimmed, blanks dropped, duplicates removed, order kept. */
export function normalizeAllowlist(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const s = String(e ?? "").trim();
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

/** Whether this caller's address is inside any entry. Unreadable entries match nothing. */
export function ipMatchesAllowlist(ip: string, entries: readonly string[]): boolean {
  const addr = parseIp(ip);
  if (!addr) return false;
  for (const e of entries) {
    const r = parseAllowlistEntry(e);
    if (!r || r.v !== addr.v) continue;
    const hostBits = BigInt((r.v === 4 ? 32 : 128) - r.bits);
    if ((addr.n >> hostBits) << hostBits === r.base) return true;
  }
  return false;
}

/**
 * Loopback, private, link-local, shared (CGNAT) and unique-local addresses:
 * what the app would see if a proxy hop were miscounted and it read the
 * proxy's address instead of the visitor's. Saving a list while the app sees
 * one of these would compare every member against the same internal address,
 * so `settings.save` refuses it.
 */
export function isInternalIp(ip: string): boolean {
  const addr = parseIp(ip);
  if (!addr) return true;
  const inRange = (entry: string) => ipMatchesAllowlist(ip, [entry]);
  if (addr.v === 4) {
    return ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"].some(inRange);
  }
  return ["::/127", "fc00::/7", "fe80::/10"].some(inRange);
}

/**
 * The refusal the gate raises. Matched by prefix on the client (the address
 * follows it), which raises the full-screen panel instead of a page of errors.
 */
export const IP_NOT_ALLOWED_ERR_PREFIX = "This workspace only allows access from approved network addresses.";

export function ipNotAllowedMessage(ip: string): string {
  return `${IP_NOT_ALLOWED_ERR_PREFIX} You are connecting from ${ip}.`;
}

/** The address named in that refusal, or null if this is some other error. */
export function ipFromNotAllowedMessage(message: string): string | null {
  if (!message.startsWith(IP_NOT_ALLOWED_ERR_PREFIX)) return null;
  const m = /You are connecting from (\S+?)\.?$/.exec(message);
  return m ? m[1] : "";
}

/** The most entries a list may hold. */
export const IP_ALLOWLIST_MAX = 200;

/**
 * How a list is stored, and which lists bite (2026-12-09, right after
 * enforcement shipped). A list saved on the Security tab since enforcement is
 * stored as `{ entries, enforcedSince }`, and only that shape is enforced. A
 * bare array is what the field saved before July 2026, when it was editable
 * and nothing checked it (and every later save carried it forward): enforcing
 * it now would block members with a list nobody has looked at in months. So
 * it stays inert until an admin saves it again on the tab, which says so and
 * puts it through the same lockout guards as any new list.
 */
export type StoredAllowlist = { entries: string[]; enforcedSince: string };

/** The stored list's entries, and whether it was saved since enforcement began. */
export function readStoredAllowlist(raw: unknown): { entries: string[]; enforced: boolean } {
  const strings = (v: unknown[]) => v.filter((e): e is string => typeof e === "string" && e.trim() !== "");
  if (Array.isArray(raw)) return { entries: strings(raw), enforced: false };
  if (raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries)) {
    const entries = strings((raw as { entries: unknown[] }).entries);
    return { entries, enforced: entries.length > 0 };
  }
  return { entries: [], enforced: false };
}

/**
 * The entries the gate enforces: those of a list saved since enforcement
 * began that it can read. A list with nothing readable enforces nothing,
 * rather than matching nobody and blocking everyone.
 */
export function enforcedAllowlist(raw: unknown): string[] {
  const r = readStoredAllowlist(raw);
  return r.enforced ? normalizeAllowlist(r.entries).filter((e) => parseAllowlistEntry(e) !== null) : [];
}

/** What settings.save stores: the enforced shape, or an empty list. */
export function storeAllowlist(entries: readonly string[], at: Date = new Date()): StoredAllowlist | string[] {
  return entries.length > 0 ? { entries: [...entries], enforcedSince: at.toISOString() } : [];
}
