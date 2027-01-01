/**
 * A settings form says whether it is saved (2027-01-01).
 *
 * Save was always on in most settings forms, so nothing on the page told a
 * change that was stored from one that wasn't; leaving asked nothing; and
 * saving one form put the others on the page back to what was stored, with
 * whatever had been changed in them. Each form now knows what the server holds
 * for it: Save is on while something differs, and leaving asks.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/button", () => ({ Button: ({ children, size: _s, ...p }: any) => createElement("button", p, children) }));
import { SaveButton } from "../client/src/components/usip/settings/SaveButton";
import { filled, savedAs, unsaved, type FormState } from "../client/src/hooks/useFormFrom";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("Save", () => {
  const html = (p: Partial<Parameters<typeof SaveButton>[0]>) => renderToStaticMarkup(createElement(SaveButton, { dirty: true, onClick: () => {}, ...p }));
  it("is on only while there is something to save that can be saved", () => {
    expect(html({})).not.toContain("disabled");
    for (const p of [{ dirty: false }, { disabled: true }, { pending: true }]) expect(html(p), JSON.stringify(p)).toContain("disabled");
  });
  it("says why it is off, and only then", () => {
    expect(html({ dirty: false })).toContain("Nothing has changed since the last save");
    expect(html({ disabled: true })).not.toContain("Nothing has changed");
  });
});

describe("what a save leaves in the boxes", () => {
  type F = { limit: string; on: boolean };
  const at = (form: F, known: F): FormState<F> => ({ form, known, of: "5:" });
  /** What useSettingsForm's `saved(sent, as)` does. */
  const landed = (s: FormState<F>, sent: F, as: F) => filled(savedAs(s, sent, "5:"), as, "5:");

  it("a number brought inside its limit is shown as it was stored, also when that is what was stored before", () => {
    const sent = { limit: "150", on: true };
    const s = landed(at(sent, { limit: "100", on: true }), sent, { limit: "100", on: true });
    expect(s.form).toEqual({ limit: "100", on: true });
    expect(unsaved(s, "5:")).toBe(false);
  });
  it("what was typed while it was saving stays, and is still to be saved", () => {
    const sent = { limit: "150", on: true };
    const s = landed(at({ limit: "70", on: true }, { limit: "100", on: true }), sent, { limit: "100", on: true });
    expect(s.form.limit).toBe("70");
    expect(unsaved(s, "5:")).toBe(true);
  });
  it("the hook does it in that order, fills by content, and asks before leaving", () => {
    const src = read("client/src/hooks/useSettingsForm.ts");
    expect(src).toContain("(sent: T, as: T = sent) => { sentIs(sent); fill(as); }");
    expect(src).toContain("useEffect(() => { if (key !== null) fill(JSON.parse(key) as T); }, [key, fill]);");
    expect(src).toContain("const dirty = canEdit && key !== null && f.dirty;\n  useUnsavedChangesGuard(dirty);");
  });
});

/** The opening tag, its children, and the line of every <Button> and <SaveButton>. */
function buttons(src: string) {
  const out: Array<{ tag: string; body: string; line: number }> = [];
  for (const m of src.matchAll(/<(Save)?Button\b/g)) {
    let i = m.index! + m[0].length;
    for (let depth = 0; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      else if (src[i] === ">" && depth === 0) break;
    }
    const tag = src.slice(m.index!, i + 1);
    out.push({ tag, body: tag.endsWith("/>") ? "" : src.slice(i + 1, src.indexOf("</Button>", i)), line: src.slice(0, m.index!).split("\n").length });
  }
  return out;
}
const disabledBy = (tag: string) => /disabled=\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(tag)?.[1] ?? "";
/** What is left of a `disabled` once "it is on its way" and "you may not" are taken out. */
const aboutTheForm = (d: string) => d.replace(/!?\(?\b(\w+\.isPending|busy|saving|pending|canEdit|isAdmin)\b\)?/g, "").replace(/[\s|&()!]/g, "");

describe("every settings form", () => {
  const files = [
    "client/src/pages/usip/Settings.tsx", "client/src/pages/usip/WebsiteVisitors.tsx", "client/src/components/usip/SpendReport.tsx",
    ...execSync("git ls-files client/src/components/usip/settings", { encoding: "utf8" }).split(/\s+/).filter((f) => f.endsWith(".tsx")),
  ];
  // A box that closes when it has saved, so it can't be taken for a saved one.
  const BOXES = ["Save agent"];

  it("has a Save that looks at what is in it", () => {
    const always: string[] = [];
    let seen = 0;
    for (const f of files) for (const b of buttons(read(f))) {
      if (!/(^|[>\s"])(Save\b|Set\s*$)/.test(b.body) || BOXES.some((x) => b.body.includes(x))) continue;
      seen++;
      if (!aboutTheForm(disabledBy(b.tag))) always.push(`${f}:${b.line}`);
    }
    expect(seen).toBeGreaterThan(10);
    expect(always).toEqual([]);
  });
  it("gives its Save button its own answer to whether anything changed", () => {
    const page = buttons(read("client/src/pages/usip/Settings.tsx")).filter((b) => b.tag.startsWith("<SaveButton"));
    expect(page.length).toBeGreaterThanOrEqual(12);
    for (const b of page) expect(b.tag, `line ${b.line}`).toMatch(/dirty=\{(\w+\.)?(dirty|configChanged)\b/);
  });
  it("a new AI key leaves the model beside it alone, and a refused one stays in its box", () => {
    const src = read("client/src/pages/usip/Settings.tsx");
    expect(src).toContain("({ ...d, [id]: { ...d[id], ...patch } })");
    expect(src).toContain('model: drafts[id]?.model ?? storedModel(id) });');
    expect(src).toContain("disabled={upsertMut.isPending || !draftChanged(p.id)}");
    // The box is emptied by the answer, not by the press.
    expect(src).toContain("}, { onSuccess: () => setDrafts((d) => (d[p.id]?.apiKey === drafts[p.id]?.apiKey ?");
    expect(src).not.toMatch(/setDraft\(p\.id, \{ apiKey: "" \}\)/);
  });
  it("asks before a typed key is left behind", () => {
    for (const f of ["WarmySenderSourceCard", "LeadOceanSourceCard", "QuickEnrichSourceCard", "ApolloSourceCard", "TableSourceKeyCard", "ReoonVerifierCard"]) {
      expect(read(`client/src/components/usip/settings/${f}.tsx`), f).toMatch(/useUnsavedChangesGuard\(!!key\.trim\(\)/);
    }
  });
  it("keeps no copy of the settings that the next answer writes over", () => {
    const src = read("client/src/pages/usip/Settings.tsx");
    // The calendar and the send window ask for themselves; the last is a switch that saves as it is flipped.
    const effects = [...src.matchAll(/useEffect\(\(\) => \{\n([\s\S]*?)\n {2}\}, \[([^\]]*)\]\);/g)].filter((m) => /settings|Q\.data|\bdata\b/.test(m[2]));
    for (const m of effects) expect(m[1], m[2]).toMatch(/setFyStart\(|setStartHour\(|setAutoExtend\(/);
    expect(src.match(/useSettingsForm/g)!.length).toBeGreaterThanOrEqual(13);
  });
});
