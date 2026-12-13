import { escapeHtml } from "@shared/escapeHtml";
import { DEFAULT_PROPOSAL_SECTIONS, htmlToExportText, proposalSectionLabel } from "@shared/proposalSections";
import { formatCalendarDate } from "@shared/calendarDate";
/**
 * Proposal PDF export — print-ready HTML generator.
 *
 * Ported from the LSI proposal-system v5 prototype (buildPrintHTML).
 * Takes a proposal + its sections / milestones / pricing / case studies
 * and returns a complete <html>...</html> string styled for print.
 *
 * Caller opens the result in a new window and calls window.print(), which
 * lets the user save as PDF via the browser's print dialog. No PDF library
 * required — keeps the bundle small.
 */

export type ProposalSectionMap = Record<string, string | null | undefined>;
export type ExportOutline = Array<{ key: string; label: string }>;

/** The sections to print, in order: the outline, then any section with text it leaves out. */
export function exportOutline(outline: ExportOutline | undefined, sections: ProposalSectionMap | undefined): ExportOutline {
  const base: ExportOutline = outline?.length ? outline : DEFAULT_PROPOSAL_SECTIONS.map((s) => ({ key: s.key, label: s.label }));
  const extra = Object.keys(sections ?? {}).filter((k) => !base.some((s) => s.key === k)).map((k) => ({ key: k, label: proposalSectionLabel(k) }));
  return [...base, ...extra];
}

export type ProposalMilestone = {
  id?: number;
  name: string;
  milestoneDate?: string | Date | null;
  description?: string | null;
  owner?: "our_team" | "client" | "both" | string | null;
  sortOrder?: number;
};

/** The proposal's current pricing version, as the client's page shows it. */
export type ExportPricing = {
  lineItems: Array<{ name: string; description: string | null; quantity: number; unitPrice: unknown; discountPct: unknown; lineTotal: unknown }>;
  subtotal: unknown;
  discountTotal: unknown;
  total: unknown;
  notes?: string | null;
  terms?: string | null;
};

export type CaseStudy = {
  id?: string | number;
  title?: string;
  client?: string;
  year?: string | number;
  summary?: string;
  results?: string;
};

export type PrintableProposal = {
  title: string;
  clientName: string;
  clientEmail?: string | null;
  clientWebsite?: string | null;
  projectType?: string | null;
  rfpDeadline?: string | Date | null;
  completionDate?: string | Date | null;
  /** Friendly company "Submitted By" block — pass the workspace's company. */
  senderOrg?: string;
  senderName?: string;
  senderTitle?: string;
  senderAddress?: string[];
  senderPhone?: string;
  senderWebsite?: string;
  /** Header logo URL — optional, omitted if blank. */
  logoUrl?: string;
};

// Tenant-neutral defaults: the caller passes the workspace's own company
// details (senderOrg = workspace name); anything not provided is simply
// omitted from the letterhead. Never hardcode a tenant here.
const DEFAULTS = {
  senderOrg: "",
  senderName: "",
  senderTitle: "",
  senderAddress: [] as string[],
  senderPhone: "",
  senderWebsite: "",
  logoUrl: "",
};

// One escaper (@shared/escapeHtml). This copy did not escape `"` while line ~371
// interpolates into src="…" and alt="…" — an org name or logo URL with a quote
// closed the attribute and everything after it parsed as more attributes, in the
// document a customer receives.
const esc = escapeHtml;

/** "2027-01-05" is a day on the calendar, the same one for every reader; anything else is an instant. */
export const exportDate = (d: string | Date | null | undefined): string => {
  if (!d) return "";
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return formatCalendarDate(d, "en-US");
  const date = new Date(d);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const fmtDate = exportDate;

/** Cents are kept: a price in a document the client signs is the exact price. */
export const exportMoney = (n: unknown): string => {
  const v = Number(n) || 0;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
};

const OWNER_LABEL: Record<string, string> = {
  our_team: "Our Team",
  client: "Client",
  both: "Both",
};

/**
 * Convert plain-text section content into formatted HTML.
 *  - Lines starting with "•" become bullets
 *  - All-caps lines >= 5 chars become <h3> subheads
 *  - Blank lines break lists
 */
function renderSection(text: string | null | undefined): string {
  if (!text) return "";
  const lines = text.split("\n");
  let html = "";
  let inList = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      continue;
    }
    if (line.startsWith("•")) {
      if (!inList) {
        html += '<ul class="blist">';
        inList = true;
      }
      html += `<li>${esc(line.replace(/^•\s*/, ""))}</li>`;
      continue;
    }
    if (inList) {
      html += "</ul>";
      inList = false;
    }
    const isSubhead =
      line.length >= 5 &&
      line === line.toUpperCase() &&
      /[A-Z]{3}/.test(line) &&
      !line.startsWith("$") &&
      !/^\d/.test(line) &&
      !line.startsWith("[") &&
      !/^https?/.test(line);
    html += isSubhead ? `<h3>${esc(line)}</h3>` : `<p>${esc(line)}</p>`;
  }
  if (inList) html += "</ul>";
  return html;
}

function renderPricing(p: ExportPricing): string {
  const hasDiscount = p.lineItems.some((l) => Number(l.discountPct) > 0);
  const cols = hasDiscount ? 5 : 4;
  const rows = p.lineItems.map((l) => `<tr>
    <td><strong>${esc(l.name)}</strong>${l.description ? `<br>${esc(l.description)}` : ""}</td>
    <td style="text-align:right">${esc(String(l.quantity))}</td>
    <td style="text-align:right">${esc(exportMoney(l.unitPrice))}</td>
    ${hasDiscount ? `<td style="text-align:right">${Number(l.discountPct) > 0 ? esc(`${Number(l.discountPct)}%`) : ""}</td>` : ""}
    <td style="text-align:right"><strong>${esc(exportMoney(l.lineTotal))}</strong></td>
  </tr>`).join("");
  const sum = (label: string, value: string, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td colspan="${cols - 1}" style="text-align:right">${label}</td><td style="text-align:right">${esc(value)}</td></tr>`;
  const discounted = Number(p.discountTotal) > 0;
  const totals = `${discounted ? sum("Subtotal", exportMoney(p.subtotal)) + sum("Discount", `-${exportMoney(p.discountTotal)}`) : ""}${sum("<strong>TOTAL</strong>", exportMoney(p.total), "total")}`;
  const box = [p.notes ? `<h3>Notes</h3>${renderSection(p.notes)}` : "", p.terms ? `<h3>Terms</h3>${renderSection(p.terms)}` : ""].join("");
  return `<table class="ptable"><thead><tr>
    <th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Price</th>${hasDiscount ? '<th style="text-align:right">Discount</th>' : ""}<th style="text-align:right">Amount</th>
  </tr></thead><tbody>${rows}${totals}</tbody></table>${box ? `<div class="paybox">${box}</div>` : ""}`;
}

function renderCaseStudies(cs: CaseStudy[] | null | undefined): string {
  if (!cs?.length) return "";
  return cs
    .map(
      (c) => `<div class="csbox">
    <div class="cstop">
      <strong>${esc(c.title || "")}</strong>
      <span class="csmeta">${esc(c.client || "")}${c.year ? " &middot; " + esc(c.year) : ""}</span>
    </div>
    ${c.summary ? `<p class="csbody">${esc(c.summary)}</p>` : ""}
    ${c.results ? `<p class="csres"><strong>Results:</strong> ${esc(c.results)}</p>` : ""}
  </div>`,
    )
    .join("");
}

function renderMilestones(ms: ProposalMilestone[] | null | undefined): string {
  if (!ms?.length) return "";
  const rows = ms
    .map(
      (m, i) => `<tr>
    <td style="text-align:center;width:32px"><span class="mnum">${i + 1}</span></td>
    <td><strong>${esc(m.name)}</strong></td>
    <td style="white-space:nowrap">${esc(fmtDate(m.milestoneDate))}</td>
    <td style="font-size:9pt;color:#475569;line-height:1.4">${esc(m.description || "")}</td>
    <td style="white-space:nowrap">${esc(OWNER_LABEL[String(m.owner)] ?? m.owner ?? "")}</td>
  </tr>`,
    )
    .join("");
  return `<table class="mstable"><thead><tr>
    <th>#</th><th>Milestone</th><th>Target Date</th><th>Description</th><th>Owner</th>
  </tr></thead><tbody>${rows}</tbody></table>`;
}

const CSS = `
@page { size: letter; margin: 0.75in 1in; }
*{box-sizing:border-box}
body{font-family:Calibri,'Segoe UI',Arial,sans-serif;font-size:10.5pt;line-height:1.45;color:#1e293b;margin:0;padding:0}
.page{max-width:6.5in;margin:0 auto}
.dh{display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:9px;border-bottom:2pt solid #1e55d0;margin-bottom:0}
.dh img{height:46px;object-fit:contain;display:block}
.dh .tag{font-size:8pt;color:#64748b;margin-top:4px}
.dh .hr{text-align:right;font-size:8.5pt;color:#64748b;line-height:1.65}
.dh .hr strong{color:#0e1e3d}
.cb{background:#1e55d0;color:#fff;padding:13px 16px}
.cb .lbl{font-size:9pt;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;opacity:.7}
.cb .ttl{font-size:15pt;font-weight:700;margin:3px 0 2px}
.cb .org{font-size:11pt;opacity:.92}
.cb .dt{font-size:8.5pt;opacity:.7;margin-top:4px}
.mt{width:100%;border-collapse:collapse}
.mt td{width:50%;vertical-align:top;padding:11px 14px;border:.75pt solid #c0cce0;font-size:9.5pt;line-height:1.65}
.mt td:first-child{border-right:none}
.ml{font-size:7.5pt;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#1e55d0;display:block;margin-bottom:5px}
.cn{background:#f0f5ff;border-left:4pt solid #1e55d0;padding:9px 14px;margin:13px 0 20px;font-size:9pt;line-height:1.55}
h2.sh{font-size:12.5pt;font-weight:700;color:#1e55d0;margin:28px 0 10px;padding-bottom:5px;border-bottom:1.5pt solid #1e55d0;page-break-after:avoid}
h3{font-size:10pt;font-weight:700;color:#0e1e3d;text-transform:uppercase;letter-spacing:.4pt;margin:14px 0 5px;page-break-after:avoid}
p{margin:0 0 7px;font-size:10.5pt;line-height:1.5}
ul.blist{margin:0 0 9px;padding-left:0;list-style:none}
ul.blist li{position:relative;padding-left:14px;margin-bottom:4px;font-size:10pt;line-height:1.45}
ul.blist li::before{content:"\\2022";position:absolute;left:0;color:#1e55d0;font-weight:bold}
table.ptable{width:100%;border-collapse:collapse;margin:10px 0 0;font-size:9.5pt}
table.ptable th{background:#1e55d0;color:#fff;padding:7px 9px;text-align:left;font-size:8.5pt;font-weight:700}
table.ptable td{padding:6px 9px;border-bottom:.5pt solid #dde3f0;vertical-align:top}
table.ptable tr:nth-child(even) td{background:#f4f6fb}
table.ptable tr.total td{font-weight:700;background:#e8eeff;border-top:1.5pt solid #1e55d0}
.paybox{border:1pt solid #b0c0e0;background:#f8fbff;padding:9px 13px;margin:12px 0 10px}
.paybox p,.paybox h3{font-size:9pt;margin-bottom:5px}
table.mstable{width:100%;border-collapse:collapse;margin:10px 0;font-size:9pt}
table.mstable th{background:#0e1e3d;color:#fff;padding:6px 9px;text-align:left;font-size:8.5pt;font-weight:700}
table.mstable td{padding:6px 9px;border-bottom:.5pt solid #dde3f0;vertical-align:top}
table.mstable tr:nth-child(even) td{background:#f8f9fc}
.mnum{display:inline-block;width:18px;height:18px;border-radius:50%;background:#1e55d0;color:#fff;text-align:center;line-height:18px;font-size:8pt;font-weight:700}
.csbox{background:#f8fbff;border-left:3pt solid #00b4a0;padding:10px 14px;margin:8px 0 10px;page-break-inside:avoid}
.cstop{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:5px;gap:10px}
.cstop strong{font-size:10.5pt;color:#0e1e3d}
.csmeta{font-size:9pt;color:#64748b;white-space:nowrap}
.csbody{font-size:9.5pt;margin:4px 0;line-height:1.5}
.csres{font-size:9.5pt;margin:4px 0 0;color:#0e1e3d;line-height:1.5;padding-top:4px;border-top:.5pt solid #c0d8d4}
table.sigtbl{width:100%;border-collapse:collapse;margin-top:22px}
table.sigtbl td{width:50%;vertical-align:top;padding:12px 14px;border:.75pt solid #c0cce0;font-size:9.5pt;line-height:1.7}
.sigline{border-top:.75pt solid #94a3b8;margin-top:28px;padding-top:4px;font-size:8.5pt;color:#94a3b8}
.df{margin-top:28px;padding-top:7px;border-top:.5pt solid #dde3f0;font-size:8pt;color:#94a3b8;text-align:center}
@media print{
  body{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
  h2.sh,h3{page-break-after:avoid}
  table{page-break-inside:avoid}
}`;

export function buildPrintHTML(opts: {
  proposal: PrintableProposal;
  sections?: ProposalSectionMap;
  milestones?: ProposalMilestone[];
  /** The current pricing version. It prints in the pricing section, as on the client's page. */
  pricing?: ExportPricing | null;
  caseStudies?: CaseStudy[];
  /** The proposal's sections in order (its plan); omitted = the default eight. */
  outline?: ExportOutline;
}): string {
  const { proposal, sections, milestones, pricing, caseStudies } = opts;
  const sender = {
    org: proposal.senderOrg ?? DEFAULTS.senderOrg,
    name: proposal.senderName ?? DEFAULTS.senderName,
    title: proposal.senderTitle ?? DEFAULTS.senderTitle,
    address: proposal.senderAddress ?? DEFAULTS.senderAddress,
    phone: proposal.senderPhone ?? DEFAULTS.senderPhone,
    website: proposal.senderWebsite ?? DEFAULTS.senderWebsite,
    logo: proposal.logoUrl ?? DEFAULTS.logoUrl,
  };

  const submittedDate = new Date().toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  // Build the sender block from only the parts that exist — blank fields
  // must not leave stray <br>s in the letterhead.
  const senderLines = [
    sender.name ? `<strong>${esc(sender.name)}</strong>` : "",
    sender.title ? esc(sender.title) : "",
    sender.org ? `<strong>${esc(sender.org)}</strong>` : "",
    ...(sender.address ?? []).map(esc),
    sender.phone ? esc(sender.phone) : "",
    sender.website ? esc(sender.website) : "",
  ].filter(Boolean).join("<br>");
  const submittedSection = `<table class="mt"><tr>
  <td>
    <span class="ml">Submitted By</span>
    ${senderLines}
  </td>
  <td>
    <span class="ml">Submitted To</span>
    <strong>${esc(proposal.clientName)}</strong><br>
    ${proposal.clientEmail ? esc(proposal.clientEmail) + "<br>" : ""}
    ${proposal.clientWebsite ? esc(proposal.clientWebsite) + "<br>" : ""}
    ${proposal.projectType ? `<br>Project type: ${esc(proposal.projectType)}<br>` : "<br>"}
    Project Deadline: ${esc(fmtDate(proposal.completionDate))}
  </td>
</tr></table>`;

  // Section numbering — skipped sections shift the rest down
  let sectionNum = 0;
  const nextNum = () => ++sectionNum;

  // The proposal's own sections, in its order and under its names
  // (templates, proposals step 1). The milestones follow the timeline
  // section, or close the document when the plan has none.
  const renderedSections: string[] = [];
  let milestonesShown = false;
  let pricingShown = !pricing?.lineItems.length;
  for (const s of exportOutline(opts.outline, sections)) {
    const body = htmlToExportText(sections?.[s.key]);
    const isTimeline = s.key === "timeline_narrative";
    const priced = s.key === "pricing" && !pricingShown;
    if (!body.trim() && !(isTimeline && milestones?.length) && !priced) continue;
    renderedSections.push(`<h2 class="sh">${nextNum()}. ${esc(s.label)}</h2>${renderSection(body)}`);
    if (priced) { renderedSections.push(renderPricing(pricing!)); pricingShown = true; }
    if (isTimeline && milestones?.length) {
      renderedSections.push(`<h3>Milestone Summary</h3>${renderMilestones(milestones)}`);
      milestonesShown = true;
    }
  }
  if (milestones?.length && !milestonesShown) {
    renderedSections.push(`<h2 class="sh">${nextNum()}. Milestones</h2>${renderMilestones(milestones)}`);
  }
  if (!pricingShown) {
    renderedSections.push(`<h2 class="sh">${nextNum()}. Pricing</h2>${renderPricing(pricing!)}`);
  }
  if (caseStudies?.length) {
    renderedSections.push(`<h2 class="sh">${nextNum()}. Case Studies</h2>${renderCaseStudies(caseStudies)}`);
  }

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>${esc(proposal.title)} — ${esc(proposal.clientName)}</title>
<style>${CSS}</style></head>
<body><div class="page">

<div class="dh">
  <div>
    ${sender.logo ? `<img src="${esc(sender.logo)}" alt="${esc(sender.org)}" onerror="this.style.display='none'"/>` : `<strong style="font-size:14pt;color:#0e1e3d">${esc(sender.org)}</strong>`}
  </div>
  <div class="hr">
    <strong>${esc(sender.org)}</strong><br>
    ${sender.address.map(esc).join(" &nbsp;&middot;&nbsp; ")}<br>
    ${esc(sender.phone)} &nbsp;&middot;&nbsp; ${esc(sender.website)}
  </div>
</div>

<div class="cb">
  <div class="lbl">Proposal for</div>
  <div class="ttl">${esc(proposal.title)}</div>
  <div class="org">${esc(proposal.clientName)}${proposal.clientWebsite ? " &nbsp;&middot;&nbsp; " + esc(proposal.clientWebsite) : ""}</div>
  <div class="dt">Submitted ${esc(submittedDate)} &nbsp;|&nbsp; Deadline: ${esc(fmtDate(proposal.rfpDeadline))} &nbsp;|&nbsp; Project Completion: ${esc(fmtDate(proposal.completionDate))}</div>
</div>

${submittedSection}

${renderedSections.join("\n")}

<table class="sigtbl">
  <tr>
    <td>
      <strong>${esc(sender.org)}</strong><br>${esc(sender.name)}, ${esc(sender.title)}
      <div class="sigline">Signature &nbsp;/&nbsp; Date</div>
    </td>
    <td>
      <strong>${esc(proposal.clientName)}</strong><br>Printed Name / Title
      <div class="sigline">Signature &nbsp;/&nbsp; Date</div>
    </td>
  </tr>
</table>

<div class="df">${esc(sender.org)} &nbsp;&middot;&nbsp; ${sender.address.map(esc).join(" &nbsp;&middot;&nbsp; ")} &nbsp;&middot;&nbsp; ${esc(sender.phone)} &nbsp;&middot;&nbsp; ${esc(sender.website)}</div>
</div></body></html>`;
}

/**
 * Open the rendered HTML in a new tab and trigger the browser print dialog.
 * User can then save as PDF or hit Cancel for print preview.
 */
export function openPrintWindow(html: string): void {
  const win = window.open("", "_blank");
  if (!win) {
    alert("Pop-up blocked. Allow pop-ups for this site to view the print preview.");
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  // Wait for fonts/images, then trigger print. setTimeout dance is the cross-
  // browser way to avoid printing a half-rendered page.
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      // User can manually print via Ctrl+P
    }
  }, 500);
}
