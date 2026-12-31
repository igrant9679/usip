/**
 * dashboardEmail.ts — a dashboard's widgets as rows of an email.
 *
 * The emailed dashboard printed `value` and nothing else, which only the
 * single-number widgets have: every chart, table, funnel, leaderboard and goal
 * arrived as "—", and money and percentages had lost their signs (sweep
 * 2026-12-12). Each widget type is written out here as the page shows it:
 * plain tables, since mail programs drop charts.
 *
 * Pure: takes what resolveWidgetData returned and the workspace's zone.
 */
import { clearYear } from "@shared/clearYear";
import { escapeHtml } from "@shared/escapeHtml";

type Line = { label: string; value: string };

const LIMIT = 12;

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const plain = (v: unknown) => num(v).toLocaleString("en-US", { maximumFractionDigits: 1 });
const money = (v: unknown) => `${num(v) < 0 ? "-" : ""}$${Math.abs(Math.round(num(v))).toLocaleString("en-US")}`;
const count = (n: unknown, one: string, many = `${one}s`) => `${plain(n)} ${num(n) === 1 ? one : many}`;

export function formatWidgetValue(v: unknown, format?: string): string {
  if (v === null || v === undefined) return "—";
  if (format === "currency") return money(v);
  if (format === "percent") return `${plain(v)}%`;
  if (format === "days") return count(v, "day");
  return typeof v === "number" ? plain(v) : String(v);
}

/** A stage key or a type as words: "closed_won" reads "Closed won". */
const words = (s: unknown) => {
  const t = String(s ?? "").replace(/[_-]+/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "—";
};

/** The lines under a widget's title, or one value beside it. */
export function widgetLines(data: any, tz: string): { value?: string; lines?: Line[]; note?: string } {
  if (!data) return { value: "—" };
  const series: any[] = Array.isArray(data.series) ? data.series : [];
  const rows: any[] = Array.isArray(data.rows) ? data.rows : [];
  switch (data.type) {
    case "funnel":
    case "pipeline_stage":
      return { lines: series.map((s) => ({ label: words(s.stage), value: `${count(s.count, "deal")} · ${money(s.value)}` })) };
    case "bar":
    case "line":
    case "area":
    case "stacked_bar": {
      const keys: string[] | undefined = data.keys;
      // Without keys the series is the value of deals, in money.
      return { lines: series.map((s) => ({ label: String(s.label ?? "—"), value: keys ? keys.map((k) => `${plain(s[k])} ${k}`).join(" · ") : money(s.value) })) };
    }
    case "pie":
    case "donut":
      return { lines: series.map((s) => ({ label: words(s.name), value: count(s.value, "deal") })) };
    case "scatter":
      return { lines: [...series].sort((a, b) => num(b.y) - num(a.y)).map((s) => ({ label: String(s.name ?? "—"), value: `${money(s.y)} · ${count(s.x, "day")} in stage` })) };
    case "heatmap": {
      const total = series.reduce((n, c) => n + num(c.count), 0);
      const top = series.filter((c) => num(c.count) > 0).sort((a, b) => num(b.count) - num(a.count)).slice(0, 3);
      return {
        value: count(total, "activity", "activities"),
        lines: top.map((c) => ({ label: `${c.day} ${String(c.hour).padStart(2, "0")}:00`, value: plain(c.count) })),
        note: top.length ? "The busiest hours." : undefined,
      };
    }
    case "table":
      return { lines: rows.map((r) => ({ label: String(r.name ?? "—"), value: money(r.value) })) };
    case "leaderboard":
      return { lines: rows.map((r) => ({ label: `${r.rank}. ${r.name}`, value: `${count(r.count, "deal")} won · ${money(r.value)}` })) };
    case "rep_performance":
      return {
        lines: rows.map((r) => ({
          label: String(r.name ?? "—"),
          value: `${count(r.deals, "deal")} won · ${money(r.revenue)} · ${money(r.pipeline)} open · ${plain(r.winRate)}% win rate · ${count(r.activities, "activity", "activities")}`,
        })),
      };
    case "activity_feed":
      return {
        lines: (Array.isArray(data.items) ? data.items : []).map((a: any) => {
          const at = new Date(a.occurredAt);
          const when = Number.isNaN(at.getTime()) ? "—" : at.toLocaleString("en-US", { ...clearYear(at), month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });
          return { label: String(a.subject ?? words(a.type)), value: when };
        }),
      };
    case "goal_progress":
      return { value: data.target == null ? `${money(data.current)} (no target set)` : `${money(data.current)} of ${money(data.target)} (${plain(data.pct)}%)` };
    case "comparison": {
      const change = data.changePct == null ? "nothing last month" : `${num(data.changePct) > 0 ? "+" : ""}${plain(data.changePct)}% on last month`;
      return { value: `${formatWidgetValue(data.current, data.format)} (${change})` };
    }
    case "email_health":
      return {
        value: `${plain(data.verifiedPct)}% checked`,
        lines: [["Valid", data.valid], ["Accept-all", data.acceptAll], ["Risky", data.risky], ["Invalid", data.invalid], ["Not checked", data.unknown]]
          .map(([label, v]) => ({ label: String(label), value: plain(v) })),
      };
    case "proposal_expiry_funnel":
      return { lines: series.map((s) => ({ label: `Last ${s.windowDays} days`, value: `${plain(s.accepted)} accepted · ${plain(s.extended)} still open · ${plain(s.expired)} expired` })) };
    default:
      return { value: formatWidgetValue(data.value, data.format) };
  }
}

const CELL = "padding:8px 12px;border-bottom:1px solid #eee;font-size:14px";
const HEAD = "padding:8px 12px 4px;font-size:14px;font-weight:600;color:#111";
const SUB = "padding:4px 12px 4px 24px;font-size:13px;color:#555";

/** One widget's table rows. */
export function renderWidgetHtml(data: any, tz: string): string {
  const title = escapeHtml(String(data?.title ?? "Widget"));
  const { value, lines, note } = widgetLines(data, tz);
  if (!lines) return `<tr><td style="${CELL};color:#555">${title}</td><td style="${CELL};font-weight:600;text-align:right">${escapeHtml(value ?? "—")}</td></tr>`;
  const shown = lines.slice(0, LIMIT);
  const head = `<tr><td style="${HEAD}">${title}</td><td style="${HEAD};text-align:right">${escapeHtml(value ?? "")}</td></tr>`;
  const body = shown.map((l) => `<tr><td style="${SUB}">${escapeHtml(l.label)}</td><td style="${SUB};text-align:right;color:#111">${escapeHtml(l.value)}</td></tr>`).join("");
  let foot = note ?? "";
  if (lines.length === 0 && !value) foot = "Nothing to show yet.";
  else if (lines.length > shown.length) foot = `${lines.length - shown.length} more on the dashboard.`;
  return `${head}${body}<tr><td colspan="2" style="padding:2px 12px 10px 24px;border-bottom:1px solid #eee;font-size:12px;color:#888">${escapeHtml(foot)}</td></tr>`;
}
