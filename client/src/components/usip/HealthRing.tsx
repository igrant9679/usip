/**
 * One ring of the Data health center: how many of the people here have an
 * email, a phone, a recent look-up (2027-01-01).
 *
 * `total` is undefined until the numbers are here, and stays so when they
 * can't be had. The ring read "0% have an email, 100% missing email" then, and
 * the same about a workspace with nobody in it.
 */
export function HealthRing({ total, pct, count, color, have, missing }: {
  total: number | undefined;
  pct: number | undefined;
  count: number | undefined;
  color: string;
  have: string;
  missing: string;
}) {
  const shown = total ? pct ?? 0 : null;
  const r = 42;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 100 100" className="size-28 shrink-0">
        <circle cx="50" cy="50" r={r} fill="none" stroke="currentColor" className="text-muted/40" strokeWidth="10" />
        {shown !== null && (
          <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(c * Math.max(0, Math.min(100, shown))) / 100} ${c}`} transform="rotate(-90 50 50)" />
        )}
        <text x="50" y={shown === null ? 55 : 48} textAnchor="middle" className="fill-foreground" fontSize="16" fontWeight="700">{shown === null ? "—" : `${shown}%`}</text>
        {shown !== null && <text x="50" y="63" textAnchor="middle" className="fill-muted-foreground" fontSize="8">{count ?? 0}</text>}
      </svg>
      <div className="space-y-1.5">
        {shown !== null ? <>
          <LegendDot color={color} label={`${shown}% ${have}`} />
          <LegendDot color="#cbd5e1" label={`${100 - shown}% ${missing}`} />
        </> : total === 0 ? <LegendDot color="#cbd5e1" label="No people yet" /> : null}
      </div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="size-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
      <span className="text-muted-foreground">{label}</span>
    </div>
  );
}
