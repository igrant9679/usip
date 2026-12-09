/**
 * ColorAvatar — deterministic hue-by-name initials avatar. One hash → same
 * colour everywhere a person appears (Deals owners, Conversations senders,
 * Team rows). Vibrance batch item (a).
 */
import { cn } from "@/lib/utils";

// Letters in each hue's 700 shade on its 100 tint (dark-mode pass, 2026-12-08):
// the 500 shades read about 2.4:1 on their tints in either mode; these read
// 4.8:1 or better. Same hues, same tints.
const HUES = [
  ["#0369A1", "#E0F2FE"], ["#6D28D9", "#EDE9FE"], ["#B45309", "#FEF3C7"],
  ["#047857", "#D1FAE5"], ["#BE185D", "#FCE7F3"], ["#0E7490", "#CFFAFE"],
  ["#BE123C", "#FFE4E6"], ["#4D7C0F", "#ECFCCB"], ["#4338CA", "#E0E7FF"],
];

export function ColorAvatar({ name, className, size = "size-7" }: { name?: string | null; className?: string; size?: string }) {
  const n = (name ?? "").trim() || "?";
  let h = 0;
  for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  const [fg, bg] = HUES[h % HUES.length];
  const initials = n.split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full text-[11px] font-semibold", size, className)}
      style={{ backgroundColor: bg, color: fg }}
      title={n}
    >
      {initials}
    </span>
  );
}
