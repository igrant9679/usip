/** Whose target it is. Somebody deactivated keeps their name; "User #12" told nobody anything. */
export function targetName(members: Array<{ userId: number; name?: string | null; email?: string | null; deactivatedAt?: unknown }>, userId: number, loading = false): string {
  const m = members.find((x) => x.userId === userId);
  if (!m) return loading ? "…" : "Somebody no longer in this workspace";
  const name = m.name || m.email || "Somebody without a name";
  return m.deactivatedAt ? `${name} (deactivated)` : name;
}
