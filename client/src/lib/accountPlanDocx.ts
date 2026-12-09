/**
 * An account plan as a Word document (MissionForge review section 4), built
 * in the browser with the same docx library the proposal export loads.
 * "For the client" leaves out every internal fact, the stakeholders' stance
 * and the risks: what is left is what the client would recognise.
 */
import { loadDocxFromCdn } from "@/pages/usip/proposalExports/buildDocx";

export type PlanForExport = {
  summary: string;
  objectives: string[];
  stakeholders: Array<{ name: string; role: string; stance: string }>;
  facts: Array<{ text: string; visibility: "public" | "internal" }>;
  risks: string[];
  actions: Array<{ title: string; dueInDays: number | null }>;
};

/** What goes in each version, in order. Pure, for the test. */
export function planSections(plan: PlanForExport, audience: "internal" | "client"): Array<{ heading: string; lines: string[] }> {
  const client = audience === "client";
  const facts = plan.facts.filter((f) => !client || f.visibility === "public").map((f) => (client ? f.text : `${f.text}${f.visibility === "internal" ? " (internal)" : ""}`));
  return [
    { heading: "Summary", lines: plan.summary ? [plan.summary] : [] },
    { heading: "Objectives", lines: plan.objectives },
    { heading: "People", lines: plan.stakeholders.map((s) => [s.name, s.role, client ? "" : s.stance].filter(Boolean).join(" · ")) },
    { heading: client ? "What we know" : "Facts", lines: facts },
    ...(client ? [] : [{ heading: "Risks", lines: plan.risks }]),
    { heading: "Next steps", lines: plan.actions.map((a) => `${a.title}${a.dueInDays != null ? ` (within ${a.dueInDays} days)` : ""}`) },
  ].filter((s) => s.lines.length > 0);
}

export async function downloadAccountPlanDocx(companyName: string, plan: PlanForExport, audience: "internal" | "client"): Promise<string> {
  const D = (await loadDocxFromCdn()) as any;
  const { Document, Packer, Paragraph, TextRun } = D;
  const children: unknown[] = [
    new Paragraph({ children: [new TextRun({ text: `Account plan: ${companyName}`, bold: true, size: 36 })], spacing: { after: 120 } }),
    new Paragraph({ children: [new TextRun({ text: `${audience === "client" ? "Shared with the client" : "Internal"} · ${new Date().toLocaleDateString()}`, color: "64748b", size: 18 })], spacing: { after: 240 } }),
  ];
  for (const s of planSections(plan, audience)) {
    children.push(new Paragraph({ children: [new TextRun({ text: s.heading, bold: true, size: 26 })], spacing: { before: 240, after: 80 } }));
    for (const line of s.lines) {
      children.push(new Paragraph({ children: [new TextRun({ text: s.heading === "Summary" ? line : `•  ${line}` })], spacing: { after: 60 } }));
    }
  }
  const doc = new Document({ styles: { default: { document: { run: { font: "Calibri", size: 21 } } } }, sections: [{ children }] });
  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const filename = `${companyName.replace(/[^\w]+/g, "-")}-account-plan${audience === "client" ? "-client" : ""}.docx`;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
  return filename;
}
