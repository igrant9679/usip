/**
 * Proposals step 2 (MissionForge review P3-P4): read a client's brief, check
 * the draft against its requirements, and "Build it for me", which drafts
 * only the empty sections and never overwrites a person's text.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, llm: [] as any[], replies: [] as Array<unknown | ((p: any) => unknown)> }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./_core/llm", async (importActual) => {
  const actual = await importActual<typeof import("./_core/llm")>();
  return {
    ...actual,
    invokeLLM: async (params: any) => {
      h.llm.push(params);
      const next = h.replies.shift();
      const value = typeof next === "function" ? await (next as (p: any) => unknown)(params) : next;
      const content = typeof value === "string" ? value : JSON.stringify(value ?? {});
      return { choices: [{ message: { content } }] };
    },
  };
});
vi.mock("./services/research/recipient", async (importActual) => ({
  ...(await importActual<typeof import("./services/research/recipient")>()),
  researchUseForProposal: async () => undefined,
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { docxText, documentText, zipEntry } from "./services/documentText";
import {
  briefChunks, briefDate, buildIsRunning, BUILD_STALE_MS, checkRequirements, mergeRequirements, readBrief, runProposalBuild,
} from "./services/proposalBrief";
import { buildSectionDraft } from "./services/proposalDraft";
import { replaceConfirm } from "@shared/proposalSections";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
function block(src: string, start: string, end: string) {
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`anchor not found: ${start}`);
  const j = src.indexOf(end, i + start.length);
  if (j < 0) throw new Error(`end not found after: ${start}`);
  return src.slice(i, j);
}
function caller(ws: number) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>) {
  try { await p; } catch (e) { return e as { code: string; message: string }; }
  throw new Error("expected a refusal");
}

/** A zip with the given files, stored (0) or deflated (8). */
function makeZip(files: Array<{ name: string; data: string; method: 0 | 8 }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.from(f.data, "utf8");
    const body = f.method === 8 ? deflateRawSync(raw) : raw;
    const name = Buffer.from(f.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(f.method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(f.method, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const PLAN = [
  { key: "goals", label: "Your goals", instruction: "Restate the goals.", targetWords: 150 },
  { key: "plan", label: "Plan of work", instruction: "Phases.", targetWords: 300 },
  { key: "price", label: "Price", instruction: "The price.", targetWords: 150, uses: ["pricing"] },
];

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.llm = [];
  h.replies = [];
  const db = h.db;
  db.rowsOf("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  db.rowsOf("proposals").push(
    { id: 90, workspaceId: 2, createdBy: 1, title: "Site", clientName: "Pike", requirements: ["Mobile first", "WCAG 2.1 AA"], status: "draft", sectionPlan: PLAN, briefText: null, contactId: null, accountId: null, clientEmail: null },
    { id: 91, workspaceId: 4, createdBy: 1, title: "Theirs", clientName: "X", requirements: ["Secret"], status: "draft", sectionPlan: PLAN, contactId: null, accountId: null, clientEmail: null },
    { id: 92, workspaceId: 2, createdBy: 1, title: "Sent", clientName: "Pike", requirements: [], status: "accepted", sectionPlan: PLAN, contactId: null, accountId: null, clientEmail: null },
  );
  db.rowsOf("proposal_sections").push({ id: 1, proposalId: 90, sectionKey: "goals", content: "<p>Written by Sam</p>" });
});

describe("the text of an uploaded brief", () => {
  const DOC = '<w:document><w:body><w:p><w:r><w:t>Scope &amp; goals</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:tab/><w:t>two</w:t></w:r></w:p></w:body></w:document>';
  it("reads a Word file's paragraphs, deflated or stored, and decodes entities", () => {
    for (const method of [8, 0] as const) {
      const zip = makeZip([{ name: "[Content_Types].xml", data: "<Types/>", method }, { name: "word/document.xml", data: DOC, method }]);
      expect(docxText(zip)).toBe("Scope & goals\nLine\ttwo");
    }
    expect(zipEntry(makeZip([{ name: "a.txt", data: "x", method: 0 }]), "missing")).toBeNull();
  });
  it("refuses what it can't read with a message a person can act on", async () => {
    await expect(documentText({ fileName: "old.doc", bytes: Buffer.from("x") })).rejects.toThrow(/\.docx or PDF/);
    await expect(documentText({ fileName: "a.docx", bytes: Buffer.from("not a zip") })).rejects.toThrow(/could not be read/);
    await expect(documentText({ fileName: "big.txt", bytes: Buffer.alloc(16 * 1024 * 1024) })).rejects.toThrow(/over 15 MB/);
    expect(await documentText({ fileName: "mail.eml", bytes: Buffer.from("Hi team,\r\nWe need a site.  \r\n") })).toBe("Hi team,\nWe need a site.");
  });
});

describe("reading a brief", () => {
  it("dedupes requirements, chunks at paragraphs and keeps only real dates", () => {
    expect(mergeRequirements([["Mobile first", "abc"], ["mobile  FIRST", "WCAG 2.1 AA"]])).toEqual(["Mobile first", "WCAG 2.1 AA"]);
    const chunks = briefChunks(`${"a".repeat(80)}\n\n${"b".repeat(80)}`, 100);
    expect(chunks).toEqual(["a".repeat(80), "b".repeat(80)]);
    expect(briefDate("2027-01-15")).toBe("2027-01-15");
    expect(briefDate("next Friday")).toBeNull();
    expect(briefDate("2027-13-45")).toBeNull();
  });

  it("leaves a fact blank when the brief doesn't state it, and reads requirements from every chunk", async () => {
    h.replies.push(
      { title: "Website rebuild", clientName: null, summary: "They need a new site.", deadline: "soon", budget: -5, sections: [{ label: "Approach", instruction: "How." }, { label: "Approach", instruction: "Dup." }] },
      { requirements: ["Must be mobile first", "Must meet WCAG 2.1 AA"] },
      { requirements: ["must be mobile first", "Hosting in the US"] },
    );
    const text = `${"Intro. ".repeat(2100)}\n\n${"More. ".repeat(500)}`;
    const r = await readBrief(2, text);
    expect(r.facts).toEqual({ title: "Website rebuild", clientName: null, summary: "They need a new site.", deadline: null, budget: null });
    expect(r.requirements).toEqual(["Must be mobile first", "Must meet WCAG 2.1 AA", "Hosting in the US"]);
    expect(r.sections?.map((s) => s.key)).toEqual(["approach", "approach_2"]);
    expect(h.llm).toHaveLength(3);
    // The rule against guessing and copying word for word is in the prompts.
    expect(h.llm[0].messages[0].content).toMatch(/never guess/);
    expect(h.llm[1].messages[0].content).toMatch(/word for word/);
    expect(h.llm.every((c) => c.outputSchema && c.workspaceId === 2)).toBe(true);
  });

  it("the procedure keeps the brief on the proposal, only in the caller's workspace", async () => {
    h.replies.push({ title: null, clientName: null, summary: null, deadline: null, budget: null, sections: [] }, { requirements: ["Accessible"] });
    const out = await caller(2).proposals.readBrief({ proposalId: 90, text: "The client needs an accessible website by spring, with a CMS." });
    expect(out.requirements).toEqual(["Accessible"]);
    expect(h.db.rowsOf("proposals").find((p: any) => p.id === 90).briefText).toMatch(/accessible website/);
    expect((await refusal(caller(2).proposals.readBrief({ proposalId: 91, text: "x".repeat(60) }))).code).toBe("NOT_FOUND");
    expect(h.db.rowsOf("proposals").find((p: any) => p.id === 91).briefText).toBeUndefined();
    expect((await refusal(caller(2).proposals.readBrief({ proposalId: 92, text: "x".repeat(60) }))).code).not.toBe(undefined);
    expect((await refusal(caller(2).proposals.readBrief({ text: "too short" }))).code).toBe("BAD_REQUEST");
  });

  it("a new proposal takes the brief's sections and text", async () => {
    const { id } = await caller(2).proposals.create({
      title: "From brief", clientName: "Pike", requirements: ["Accessible"], briefText: "The brief.",
      sectionPlan: [{ label: "Our understanding", instruction: "Restate." }, { label: "Price", instruction: "Cost.", uses: ["pricing"] }],
    } as any);
    const row = h.db.rowsOf("proposals").find((p: any) => p.id === id);
    expect(row.briefText).toBe("The brief.");
    expect(row.sectionPlan.map((s: any) => s.key)).toEqual(["our_understanding", "price"]);
    expect(row.requirements).toEqual(["Accessible"]);
  });

  it("the drafter reads the client's brief", async () => {
    h.db.rowsOf("proposals").find((p: any) => p.id === 90).briefText = "Pike wants a faster site for members.";
    const b = await buildSectionDraft(h.db, { workspaceId: 2, proposalId: 90, sectionKey: "plan" });
    expect(b.user).toContain("<client_brief>");
    expect(b.user).toContain("faster site for members");
  });
});

describe("checking the draft against the requirements", () => {
  it("rates each requirement, defaults to missing, drops section keys not in the plan, and stores it", async () => {
    h.replies.push({ results: [
      { n: 1, status: "addressed", section: "goals", evidence: "mobile first layout" },
      { n: 2, status: "partial", section: "nope", evidence: "mentions access" },
    ] });
    const c = await checkRequirements(h.db, 2, 90);
    expect(c.items.map((i) => [i.status, i.sectionKey])).toEqual([["addressed", "goals"], ["partial", null]]);
    expect(h.db.rowsOf("proposals").find((p: any) => p.id === 90).requirementCheck.items).toHaveLength(2);
    expect(h.llm[0].messages[1].content).toContain("1. Mobile first");
    expect(h.llm[0].messages[1].content).toContain("Written by Sam");
  });
  it("a status the model made up counts as missing", async () => {
    h.replies.push({ results: [{ n: 1, status: "done", section: "goals", evidence: "x" }, { n: 2, status: "yes", section: null, evidence: "" }] });
    const c = await checkRequirements(h.db, 2, 90);
    expect(c.items.map((i) => i.status)).toEqual(["missing", "missing"]);
  });
  it("with nothing written, every requirement is missing and no AI is called", async () => {
    h.db.rowsOf("proposal_sections").length = 0;
    const c = await checkRequirements(h.db, 2, 90);
    expect(c.items.every((i) => i.status === "missing" && i.evidence === "Nothing is written yet.")).toBe(true);
    expect(h.llm).toHaveLength(0);
  });
  it("never reads another workspace's proposal", async () => {
    expect((await refusal(caller(2).proposals.checkRequirements({ proposalId: 91 }))).code).toBe("NOT_FOUND");
    expect(h.llm).toHaveLength(0);
  });
});

describe("Build it for me", () => {
  it("drafts only the empty sections, keeps each in History, checks the requirements and tells the person", async () => {
    h.replies.push("<p>Plan text [CONFIRM: start date]</p>", "<p>Price text</p>", { results: [] });
    const s = await runProposalBuild(h.db, { workspaceId: 2, proposalId: 90, userId: 1 });
    expect(s).toMatchObject({ state: "done", drafted: ["plan", "price"], skipped: ["goals"], failed: [] });
    const sections = h.db.rowsOf("proposal_sections").filter((x: any) => x.proposalId === 90);
    expect(sections.find((x: any) => x.sectionKey === "goals").content).toBe("<p>Written by Sam</p>");
    expect(sections.find((x: any) => x.sectionKey === "plan").content).toContain("[CONFIRM: start date]");
    expect(h.db.rowsOf("proposal_revisions").map((r: any) => r.sectionKey)).toEqual(["plan", "price"]);
    expect(h.db.rowsOf("proposals").find((p: any) => p.id === 90).buildState.state).toBe("done");
    const note = h.db.rowsOf("notifications").at(-1);
    expect(note).toMatchObject({ workspaceId: 2, userId: 1, relatedType: "proposal", relatedId: 90 });
    expect(note.title).toMatch(/^Drafted 2 sections/);
    // Drafting calls carry the sender's brand; nothing is emailed.
    expect(h.llm.slice(0, 2).every((c) => c.sendersBrand === true)).toBe(true);
  });

  it("leaves alone a section someone writes in while its draft is being made", async () => {
    h.replies.push(() => {
      h.db.rowsOf("proposal_sections").push({ id: 50, proposalId: 90, sectionKey: "plan", content: "<p>Typed meanwhile</p>" });
      return "<p>AI plan</p>";
    }, "<p>Price</p>");
    const s = await runProposalBuild(h.db, { workspaceId: 2, proposalId: 90, userId: 1 });
    expect(s.skipped).toEqual(["goals", "plan"]);
    expect(h.db.rowsOf("proposal_sections").find((x: any) => x.id === 50).content).toBe("<p>Typed meanwhile</p>");
  });

  it("a section the AI can't draft is listed, and the run goes on", async () => {
    h.replies.push("", "<p>Price</p>", { results: [] });
    const s = await runProposalBuild(h.db, { workspaceId: 2, proposalId: 90, userId: 1 });
    expect(s).toMatchObject({ drafted: ["price"], failed: ["plan"] });
  });

  it("one run at a time, in the caller's workspace, never on a sent proposal; a stale run doesn't block", async () => {
    const p = h.db.rowsOf("proposals").find((x: any) => x.id === 90);
    p.buildState = { state: "running", startedAt: new Date().toISOString() };
    expect((await refusal(caller(2).proposals.buildAll({ proposalId: 90 }))).code).toBe("CONFLICT");
    expect(buildIsRunning({ state: "running", startedAt: new Date(Date.now() - BUILD_STALE_MS - 1000).toISOString() })).toBe(false);
    expect((await refusal(caller(2).proposals.buildAll({ proposalId: 91 }))).code).toBe("NOT_FOUND");
    await refusal(caller(2).proposals.buildAll({ proposalId: 92 }));
    expect(h.llm).toHaveLength(0);
  });
});

describe("answering the open questions", () => {
  it("replaces every matching [CONFIRM] and escapes the answer", () => {
    const html = "<p>Start on [CONFIRM: start date]. Again [confirm:  Start date ].</p><p>[CONFIRM: other]</p>";
    expect(replaceConfirm(html, "start date", "March <3>")).toBe("<p>Start on March &lt;3&gt;. Again March &lt;3&gt;.</p><p>[CONFIRM: other]</p>");
    expect(replaceConfirm("[CONFIRM: cost ($)]", "cost ($)", "$5k")).toBe("$5k");
  });
});

describe("the screens", () => {
  const detail = read("client/src/pages/usip/ProposalDetail.tsx");
  const wizard = read("client/src/components/usip/NewProposalDialog.tsx");
  it("the wizard fills only blank fields from the brief and sends its sections and text", () => {
    const apply = block(wizard, "function applyBrief(", "\n  }\n");
    for (const f of ["title: f.title ||", "clientName: f.clientName ||", "description: f.description ||", "rfpDeadline: f.rfpDeadline ||", "budget: f.budget ||"]) expect(apply).toContain(f);
    expect(wizard).toContain("sectionPlan: brief?.sections?.length && useBriefSections ? brief.sections : undefined,");
    expect(wizard).toContain("briefText: brief?.briefText || undefined,");
  });
  it("Build it for me asks first and says what it won't touch", () => {
    const panel = block(detail, "function BuildPanel(", "\nfunction ConfirmAnswers(");
    expect(panel).toContain("<ConfirmButton");
    expect(panel).toContain("Sections that already have text are not touched");
    expect(panel).toContain("nothing is sent to the client");
  });
  it("a filled-in answer is saved with a History copy", () => {
    const answers = block(detail, "function ConfirmAnswers(", "\n}\n");
    expect(answers).toContain("saveRevision.mutate({ proposalId, sectionKey: vars.sectionKey, content: vars.content })");
    expect(answers).toContain("replaceConfirm(sectionMap[key]");
  });
});
