/**
 * Work typed into a page, not a pop-up, asks before it is left behind (2027-01-01).
 *
 * A proposal's prices, a deal's win reason, a sequence's settings, a chat
 * agent, a help article, a tour, a meeting's new times: each kept what was
 * typed in the page alone, and one click in the menu threw it away unasked.
 * A deal's reason went even without leaving: changing the close date beside it
 * put the stored reason back.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name).replace(/\\/g, "/")] : []));
const page = (name: string) => read(`client/src/pages/usip/${name}.tsx`);
const part = (name: string) => read(`client/src/components/usip/${name}.tsx`);

describe("a page that holds typed work", () => {
  /** Nothing of a person's own is lost by leaving these, or a pop-up holds it. */
  const FINE: Record<string, string> = {
    "client/src/pages/usip/Customers.tsx": "in a pop-up form",
    "client/src/pages/usip/LinkedInEnrichmentImport.tsx": "a pasted list",
    "client/src/pages/usip/MindmapCanvas.tsx": "saves itself",
    "client/src/pages/usip/Products.tsx": "in a pop-up form",
    "client/src/pages/usip/QBRs.tsx": "in a pop-up form",
    "client/src/pages/usip/Quotes.tsx": "in a pop-up form",
    "client/src/pages/usip/ResearchPipeline.tsx": "one line that starts a run",
    "client/src/pages/usip/Sequences.tsx": "no longer reachable",
    "client/src/pages/usip/Tasks.tsx": "in a pop-up form",
    "client/src/pages/usip/EmailBuilder.tsx": "saves itself",
  };
  const PROTECTED = /useUnsavedChangesGuard|useSettingsForm|useKept\w+|useRegisterDraft|useResearchDraft|useDraft\b/;

  it("asks, keeps it, or is named here with the reason", () => {
    const bare = walk("client/src/pages/usip").filter((f) => /<[Tt]extarea/.test(read(f)) && !PROTECTED.test(read(f)));
    // A page whose text boxes are all in pop-ups has nothing in the page itself.
    const inPage = bare.filter((f) => {
      const s = read(f);
      const boxes = [...s.matchAll(/<(Dialog|Sheet)\b/g)].map((m) => [m.index!, s.indexOf(`</${m[1]}>`, m.index!)]);
      return [...s.matchAll(/<[Tt]extarea/g)].some((m) => !boxes.some(([a, b]) => a < m.index! && m.index! < b));
    });
    expect(inPage.filter((f) => !FINE[f])).toEqual([]);
  });

  it("names only pages that are still there", () => {
    for (const f of Object.keys(FINE)) expect(/<[Tt]extarea/.test(read(f)), f).toBe(true);
  });
});

describe("what each of them asks about", () => {
  it.each([
    ["a proposal's details", page("ProposalDetail"), "useUnsavedChangesGuard(editing && typedIn(form, opened).length > 0,"],
    ["a proposal's prices", part("ProposalPricing"), "useUnsavedChangesGuard(!!opened && typedIn({ lines, notes, terms }, opened).length > 0,"],
    ["a chat agent", page("ChatAgents"), "useUnsavedChangesGuard(dirty,"],
    ["a fact a chat agent knows", page("ChatAgents"), 'useUnsavedChangesGuard(!!draft && (draft.title !== (was?.title ?? "") || draft.body !== (was?.body ?? "")),'],
    ["a help article", page("HelpCenter"), "useUnsavedChangesGuard(typedIn(form, opened).length > 0,"],
    ["a tour", page("TourBuilder"), "useUnsavedChangesGuard(typedIn({ form, steps }, opened).length > 0,"],
    ["a proposed meeting", page("MeetingsV2"), "useUnsavedChangesGuard(editing && typedIn(held, opened).length > 0,"],
    ["a note being changed", page("ARECampaignDetail"), "useUnsavedChangesGuard(editingId !== null && editBody !== editFrom,"],
  ])("%s", (_what, src, guard) => { expect(src).toContain(guard); });

  it("is asked where something on the same page takes its place too", () => {
    expect(page("ChatAgents")).toContain("const open = (id: number | null) => { if (id !== selectedId) askBeforeLeaving(() => show(id)); };");
    expect(page("ChatAgents")).not.toMatch(/onClick=\{\(\) => setSelectedId/);
    expect(page("ChatAgents")).toContain("askBeforeLeaving(() => create.mutate(");
    expect(page("HelpCenter")).toContain("onClick={() => askBeforeLeaving(handleCancel)}");
    expect(page("HelpCenter")).toContain("askBeforeLeaving(() => setActiveTab(tab.id))");
    expect(page("TourBuilder")).toContain("askBeforeLeaving(() => { setEditing(null); setIsNew(false); })");
    expect(page("MeetingsV2")).toContain("onChange={(v) => askBeforeLeaving(() => setView(v))}");
    expect(page("SequenceEditor")).toContain("askBeforeLeaving(() => { meta.discard(); setTab(t); })");
  });
});

describe("a form that is filled again by its page", () => {
  it("keeps a deal's reason while something beside it is saved", () => {
    const s = page("OpportunityDetail");
    expect(s).toContain("const why = useSettingsForm({ reason: \"\" }, data?.opportunity ? { reason: storedReason } : null, true, id);");
    expect(s).not.toContain("setReason(");
    expect(s).toContain("disabled={update.isPending || !why.dirty}");
  });

  it("turns a sequence's Save on for a change, and says it was saved", () => {
    const s = page("SequenceEditor");
    expect(s).toMatch(/const meta = useSettingsForm\(.*, true, id\);/);
    expect(s).toContain("disabled={updateMeta.isPending || !meta.dirty || !name.trim()");
    expect(s).toContain('toast.success("Sequence settings saved")');
    const p = part("SequenceSendingSettings");
    expect(p).toContain("useSettingsForm(stored, stored, true, sequenceId)");
    expect(p).toContain("disabled={save.isPending || scoreBad || !f.dirty}");
  });

  it("turns a chat agent's Save on for a change, in both places", () => {
    expect(page("ChatAgents").match(/disabled=\{update\.isPending \|\| !dirty\} onClick=\{save\}/g)).toHaveLength(2);
  });
});

describe("a note on a campaign's person", () => {
  const s = page("ARECampaignDetail");
  it("waits under that person, with who it mentions", () => {
    expect(s).toContain("const noteKey = `dossier-note:${prospectId}`;");
    expect(s).toContain("const [draft, setDraft] = useKeptDraft(noteKey);");
    expect(s).toContain("const [picked, setPicked] = useKeptDraft(`${noteKey}:who`);");
    expect(s).toContain('<Textarea data-kept aria-label="New note"');
  });
  it("notifies only people picked whose name is still in it, and forgets them with the text", () => {
    expect(s).toContain("m.name && picked.split(\",\").includes(String(m.userId)) && draft.includes(`@${m.name}`)");
    expect(s).toContain('const write = (text: string) => { setDraft(text); if (!text.trim()) setPicked(""); };');
    expect(s).toContain("mentionUserIds: notified,");
  });
  it("is cleared by its own save, not by another person's", () => {
    expect(s).toContain("draftSent(`dossier-note:${sent.prospectId}`, sent.body); keepDraft(`dossier-note:${sent.prospectId}:who`, \"\");");
  });
});
