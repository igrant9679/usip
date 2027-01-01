/**
 * What is typed while a save is on its way stays (2026-12-31).
 *
 * Ten forms are filled again by the answer that follows their own save, and
 * the whole form was replaced: whatever was typed in between was gone, on a
 * page that said "Saved". The email builder lost more: Publish sent the status
 * alone, so the edits of the last half minute were not in the published
 * template, and the stored version then replaced them on screen.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  template: null as null | Record<string, unknown>, me: 1, manager: false,
  sent: [] as Array<[string, any]>, clicks: new Map<string, { press?: () => void; disabled?: boolean }>(),
  asked: [] as Array<{ title: string; description?: unknown; yes: () => void }>,
}));
vi.mock("@/components/usip/Common", async (a) => ({ ...(await a<object>()), confirmAction: (o: { title: string; description?: unknown }, yes: () => void) => { h.asked.push({ ...o, yes }); } }));
vi.mock("@/lib/trpc", () => {
  const cache = new Proxy({}, { get: () => new Proxy({}, { get: () => ({ invalidate: () => {}, setData: () => {} }) }) });
  return {
    trpc: new Proxy({}, {
      get: (_t, ns: string) => ns === "useUtils" ? () => cache : new Proxy({}, {
        get: (_u, proc: string) => ({
          useQuery: () => ({ data: ns === "emailTemplates" && proc === "get" ? h.template : undefined, isLoading: false, error: null, refetch: async () => ({}) }),
          useMutation: () => ({ mutate: (v: unknown) => { h.sent.push([`${ns}.${proc}`, v]); }, mutateAsync: async (v: unknown) => { h.sent.push([`${ns}.${proc}`, v]); return {}; }, isPending: false }),
        }),
      }),
    }),
  };
});
vi.mock("wouter", () => ({ useLocation: () => ["/email-builder/7", () => {}], useRoute: () => [true, { id: "7" }], useSearch: () => "", Link: ({ children }: any) => createElement("a", null, children) }));
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: false, isManager: h.manager }) }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: h.me } }) }));
vi.mock("@/components/usip/Shell", () => ({ Shell: ({ children }: any) => createElement("main", null, children), PageHeader: () => null, SubNav: () => null, QueryError: () => null }));
vi.mock("@/components/usip/research/ResearchSectorPicker", () => ({ ResearchSectorPicker: () => null, rememberSector: () => {}, useRememberedSector: () => [undefined, () => {}] }));
// Buttons are found by their name and pressed through their handler: there is no browser here.
vi.mock("react/jsx-dev-runtime", async (a) => {
  const real = await a<typeof import("react/jsx-dev-runtime")>();
  const text = (c: any): string => c == null || typeof c === "boolean" ? "" : Array.isArray(c) ? c.map(text).join("") : typeof c === "object" ? text(c.props?.children) : String(c);
  return {
    ...real,
    jsxDEV: (type: any, props: any, ...rest: any[]) => {
      if (type === "button") h.clicks.set(String(props["aria-label"] ?? text(props.children)).trim(), { press: props.onClick, disabled: props.disabled });
      return (real as any).jsxDEV(type, props, ...rest);
    },
  };
});

import { filled, refill, savedAs, typedIn, unsaved, type FormState } from "../client/src/hooks/useFormFrom";
import { templateLeftovers as leftIn } from "../client/src/lib/templateLeftovers";
import { brandingForm } from "../client/src/components/usip/settings/BrandingSection";
import { BLOCK_DEFS, Builder, STARTER_TEMPLATES, storedAs } from "../client/src/pages/usip/EmailBuilder";
import { stillToSave } from "../client/src/pages/usip/Team";

type F = { a: string; b: string; list?: string[] };
const from = (form: F, of: string | null = "2:"): FormState<F> => ({ form, known: form, of });
const type = (s: FormState<F>, p: Partial<F>): FormState<F> => ({ ...s, form: { ...s.form, ...p } });

describe("a form filled again after its own save", () => {
  it("keeps what was typed while the save was on its way, takes the rest, and still says it is unsaved", () => {
    const sent = type(from({ a: "old", b: "old" }), { a: "saved" });
    const typing = type(sent, { b: "typed since" });
    const landed = savedAs(typing, sent.form, "2:");
    expect(unsaved(landed, "2:")).toBe(true);
    const answer = filled(landed, { a: "saved, tidied", b: "old" }, "2:");
    expect(answer.form).toEqual({ a: "saved, tidied", b: "typed since" });
    expect(unsaved(answer, "2:")).toBe(true);
  });
  it("comes out the same when the answer is here before the save is noted", () => {
    const sent = type(from({ a: "old", b: "old" }), { a: "saved" });
    const answer = filled(type(sent, { b: "typed since" }), { a: "saved", b: "old" }, "2:");
    expect(answer.form).toEqual({ a: "saved", b: "typed since" });
    expect(savedAs(answer, sent.form, "2:").form).toEqual({ a: "saved", b: "typed since" });
    expect(unsaved(savedAs(answer, sent.form, "2:"), "2:")).toBe(true);
  });
  it("nothing typed since: it is what the server says, and saved", () => {
    const sent = type(from({ a: "old", b: "x" }), { a: " new " });
    const answer = filled(savedAs(sent, sent.form, "2:"), { a: "new", b: "changed elsewhere" }, "2:");
    expect(answer.form).toEqual({ a: "new", b: "changed elsewhere" });
    expect(unsaved(answer, "2:")).toBe(false);
  });
  it("typing something and taking it back is not a change", () => {
    const s = type(type(from({ a: "x", b: "", list: ["one"] }), { a: "y", list: ["one", "two"] }), { a: "x", list: ["one"] });
    expect(typedIn(s.form, s.known)).toEqual([]);
    expect(unsaved(s, "2:")).toBe(false);
  });
  it("another workspace or record: nothing typed is carried over, and until its answer is here there is nothing to save", () => {
    const typed = type(from({ a: "ours", b: "ours" }), { a: "typed in workspace 2" });
    expect(unsaved(typed, "4:")).toBe(false);
    const other = filled(typed, { a: "theirs", b: "theirs" }, "4:");
    expect(other).toEqual({ form: { a: "theirs", b: "theirs" }, known: { a: "theirs", b: "theirs" }, of: "4:" });
    // A save begun in the old workspace lands after the switch.
    expect(savedAs(other, typed.form, "2:")).toBe(other);
  });
  it("where nothing is stored yet, a first change can be saved", () => {
    const blank = from({ a: "", b: "" }, null);
    expect(unsaved(blank, "2:")).toBe(false);
    expect(unsaved(type(blank, { a: "first" }), "2:")).toBe(true);
    const s = type(blank, { a: "first" });
    expect(unsaved(savedAs(s, s.form, "2:"), "2:")).toBe(false);
  });
  it("a box the server no longer knows is dropped, unless it was typed in", () => {
    expect(refill({ a: "1", b: "2" } as F, { a: "1", b: "2" }, { a: "1" } as F)).toEqual({ a: "1" });
    expect(refill({ a: "1", b: "3" } as F, { a: "1", b: "2" }, { a: "1" } as F)).toEqual({ a: "1", b: "3" });
  });
});

describe("every form filled by the answer to its own save uses it, and says what it sent", () => {
  const read = (p: string) => readFileSync(`client/src/${p}`, "utf8").replace(/\r\n/g, "\n");
  const FORMS: Array<[string, string[]]> = [
    ["pages/usip/ARESettings.tsx", ["saved(form)"]],
    ["pages/usip/BrandVoice.tsx", ["saved(form)", "if (profile === null) fill(DEFAULT_FORM);"]],
    ["pages/usip/LeadScoring.tsx", ["saved(cfg)"]],
    ["pages/usip/NotificationPrefs.tsx", ["saved(form)"]],
    ["pages/usip/ProposalLibrary.tsx", ["standing.saved({ text: instructions })"]],
    ["pages/usip/Settings.tsx", ["{ onSuccess: () => { saved(form); setPassword((now) => (now === password ? \"\" : now)); } })", "} as any, { onSuccess: () => saved(form) });", "cfg.data === undefined ? null : cfg.data === null ? NO_SMTP : {"]],
    ["components/usip/settings/SignatureSection.tsx", ["own.saved({ text: sig })", "shared.saved({ text: wsSig })"]],
    ["components/usip/AccountPlanPanel.tsx", ["saved(plan)", "useFormFrom<Plan>(EMPTY, accountId)"]],
    ["components/usip/QualificationPanel.tsx", ["saved(form)", "(NOT_SCORED, opportunityId)"]],
    ["components/usip/CustomFieldsPanel.tsx", ["saved(draft)", "(NOTHING, `${entityType}:${entityId}`)"]],
  ];
  it.each(FORMS)("%s", (path, must) => {
    const src = read(path);
    expect(src).toMatch(/from "@\/hooks\/use(FormFrom|SettingsForm)"/);
    for (const m of must) expect(src, m).toContain(m);
    expect(src).not.toMatch(/setDirty\(|setIsDirty\(/);
  });
});

const render = () => { h.clicks.clear(); return renderToStaticMarkup(createElement(Builder, { templateId: 7 })); };
describe("the email builder", () => {
  beforeEach(() => { h.sent.length = 0; h.asked.length = 0; h.me = 1; h.manager = false; h.template = { id: 7, name: "Spring", subject: "Hi", status: "draft", designData: [], createdByUserId: 1 }; });

  it("Publish names what is left first, and then sends the template as it is on screen, not only its new status", () => {
    render();
    h.clicks.get("Publish")!.press!();
    expect(h.asked.map((a) => [a.title, a.description])).toEqual([["Publish it like this?", "There is no subject line. Everyone who uses this template sends it as it is."]]);
    expect(h.sent).toEqual([]);
    h.asked[0].yes();
    expect(h.sent).toHaveLength(1);
    const [to, v] = h.sent[0];
    expect(to).toBe("emailTemplates.save");
    expect(v).toMatchObject({ id: 7, status: "active", subject: "", designData: [] });
  });
  it("an emptied name is left out of a save, so the rest is still saved", () => {
    expect(storedAs({ templateName: "  ", subject: "Hi", blocks: [] })).toEqual({ name: undefined, subject: "Hi", designData: [] });
    expect(storedAs({ templateName: " Spring ", subject: "Hi", blocks: [] }).name).toBe("Spring");
  });
  it("a colleague's template can be looked at and copied; a rep gets no button the server refuses", () => {
    h.template = { ...h.template, createdByUserId: 9 };
    const html = render();
    expect(html).toContain("This template belongs to a colleague.");
    expect([...h.clicks.keys()]).toContain("Duplicate");
    for (const b of ["Publish", "Save", "Archive"]) expect([...h.clicks.keys()], b).not.toContain(b);
    h.manager = true;
    expect(render()).not.toContain("belongs to a colleague");
    expect([...h.clicks.keys()]).toEqual(expect.arrayContaining(["Publish", "Save", "Archive"]));
  });
  it("your own is yours to edit; archiving is a manager's", () => {
    expect(render()).not.toContain("belongs to a colleague");
    expect([...h.clicks.keys()]).toEqual(expect.arrayContaining(["Publish", "Save"]));
    expect([...h.clicks.keys()]).not.toContain("Archive");
  });

  const src = readFileSync("client/src/pages/usip/EmailBuilder.tsx", "utf8").replace(/\r\n/g, "\n");
  const part = (a: string, b: string) => { const i = src.indexOf(a); expect(i, a).toBeGreaterThan(-1); const j = src.indexOf(b, i); expect(j, b).toBeGreaterThan(i); return src.slice(i, j); };
  it("the stored version never replaces edits of the template on screen", () => {
    expect(part("// Load template data", "}, [template]);")).toContain("if (template && !(loadedId.current === template.id && edits.dirty)) {");
    expect(part("const markDirty = useCallback(() => {", "}, []);")).toContain("edits.edit();");
    expect(part("const insertSectionBlocks = useCallback(", "}, []);")).toContain("markDirty();");
  });
  it("a save covers the edits there were when it began, and Preview and Duplicate send them first", () => {
    const save = part("const handleSave = useCallback(", "}, [templateId, saveMutation]);");
    expect(save.indexOf("const upTo = edits.begin();")).toBeLessThan(save.indexOf("await saveMutation.mutateAsync(stored());"));
    expect(save).toContain("covered(upTo);");
    expect(save).toContain("return false;");
    expect(part("const handlePreview = async () => {", "previewQuery.refetch()")).toContain("if (edits.dirty && !(await handleSave())) return;");
    expect(part("const duplicate = async () => {", "duplicateMutation.mutate(")).toContain("if (edits.dirty && !(await handleSave())) return;");
  });
  it("opened again at once, it shows the edits that were saved on leaving", () => {
    const leave = part("useEffect(() => () => {\n    const d = latestDraft.current;", "}, [templateId]);");
    expect(leave).toContain("if (loadedId.current === templateId && edits.begin() > 0) {");
    expect(leave.indexOf("emailTemplates.get.setData(")).toBeLessThan(leave.indexOf('if (d.saveState !== "unsaved") return;'));
    expect(leave).toContain(".finally(() => utils.emailTemplates.get.invalidate({ id: templateId }));");
  });
});

describe("a ready-made template before it goes out", () => {
  const templateLeftovers = (b: Parameters<typeof leftIn>[0]) => leftIn(b, "Hello");
  const starter = (id: string) => STARTER_TEMPLATES.find((t) => t.id === id)!.blocks;
  it("no footer names a year or an address that isn't yours", () => {
    const all = JSON.stringify([BLOCK_DEFS.map((d) => d.defaultProps), STARTER_TEMPLATES]);
    expect(all).not.toMatch(/\b20\d\d\b/);
    expect(all).not.toMatch(/Main St|Your Company/);
    expect(all).toContain("© {{senderCompany}}. All rights reserved.");
    const ai = readFileSync("server/routers/emailBuilder.ts", "utf8");
    expect(ai).not.toMatch(/a9 20\d\d/);
    expect(ai).toContain("The footer names no year and no street address");
  });
  it("Publish names a button without a link, an image block without an image, and words nobody replaced", () => {
    for (const url of ["", " ", "#", "http://", "https://", "HTTPS://", undefined]) expect(templateLeftovers([{ type: "button", props: { label: "Book a call", url } }]), String(url)).toEqual(['The button "Book a call" has no link.']);
    expect(templateLeftovers([{ type: "button", props: { label: " ", url: "#" } }])).toEqual(["A button has no link and no label."]);
    expect(templateLeftovers([{ type: "text", props: { content: "<p>We saw [specific result] at [your client].</p><p>Room [2] and {{firstName}}</p>" } }])).toEqual(["[specific result] is still to be filled in.", "[your client] is still to be filled in."]);
    expect(templateLeftovers([{ type: "image", props: { src: "" } }, { type: "image" }])).toEqual(["An image block has no image."]);
    for (const d of BLOCK_DEFS) expect(templateLeftovers([{ type: d.type, props: d.defaultProps }]).length > 0, d.type).toBe(!["divider", "spacer", "footer"].includes(d.type));
  });
  it("every starter's unfinished parts are named, and a finished email is not held up", () => {
    for (const t of STARTER_TEMPLATES.filter((x) => x.blocks.some((b) => b.type === "button" || b.type === "image"))) expect(templateLeftovers(t.blocks).length, t.id).toBeGreaterThan(0);
    expect(templateLeftovers(starter("follow_up"))).toEqual(["[specific result] is still to be filled in.", 'The button "Pick a Time" has no link.']);
    expect(JSON.stringify(STARTER_TEMPLATES)).not.toMatch(/opted in/i);
    const done = starter("simple_intro").map((b) => (b.type === "button" ? { ...b, props: { ...b.props, url: "https://example.org/call" } } : b));
    expect(templateLeftovers(done)).toEqual([]);
    expect(templateLeftovers([{ type: "button", props: { label: "Read", url: "{{bookingLink}}" } }, { type: "text", props: { content: "<p>Hello</p>" } }])).toEqual([]);
    expect(starter("blank")).toEqual([]);
    expect(leftIn([], " ")).toEqual(["There is no subject line."]);
    expect(leftIn([], "News for [company type]")).toEqual(["[company type] is still to be filled in."]);
  });
  it("with nothing left, Publish doesn't ask", () => {
    const src = readFileSync("client/src/pages/usip/EmailBuilder.tsx", "utf8").replace(/\r\n/g, "\n");
    const p = src.slice(src.indexOf("const publish = () => {"), src.indexOf("const duplicate = async"));
    expect(p).toContain("const left = templateLeftovers(blocks, subject);\n    if (!left.length) { go(); return; }");
  });
});

describe("Branding, and a member's permissions", () => {
  const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  it("Branding's three answers make one form, and a workspace with none of them gets a blank one", () => {
    const f = brandingForm({ brandPrimary: "#C0561B", companyDescription: "Maps", companyKeywords: ["map"] }, { tone: "direct", avoidWords: ["cheap"], applyToAI: false }, { logoUrl: "https://example.org/l.png" });
    expect(f).toMatchObject({ brandPrimary: "#C0561B", description: "Maps", keywords: ["map"], topics: [], tone: "direct", avoidWords: ["cheap"], applyToAI: false, logoUrl: "https://example.org/l.png", website: "" });
    expect(brandingForm({}, null, {})).toEqual({ logoUrl: "", brandPrimary: "#14B89A", description: "", valueProp: "", industry: "", website: "", keywords: [], topics: [], tone: "professional", vocabulary: [], avoidWords: [], applyToAI: true });
    expect(brandingForm({}, { tone: "shouting" }, {}).tone).toBe("professional");
  });
  it("Branding is filled from the answers, and a save covers what it sent", () => {
    const src = read("client/src/components/usip/settings/BrandingSection.tsx");
    expect(src).toContain("if (!settings.data || !branding.data || voice.data === undefined) return;\n    fill(brandingForm(settings.data, voice.data, branding.data));");
    const save = src.slice(src.indexOf("const save = async () => {"), src.indexOf("const loading ="));
    expect(save.indexOf("saveLogo.mutateAsync(")).toBeLessThan(save.indexOf("saved(form);"));
    expect(save.indexOf("saved(form);")).toBeLessThan(save.indexOf("utils.settings.get.invalidate()"));
    // Every box belongs to one of the three saves.
    const keys = [...src.matchAll(/^const IN_\w+ = (\[.*\]) as const;$/gm)].flatMap((m) => JSON.parse(m[1]) as string[]);
    expect([...keys].sort()).toEqual(Object.keys(brandingForm(null, null, null)).sort());
  });
  it("a permission flipped while the last ones are saved is still to be saved", () => {
    const none = () => false;
    expect(stillToSave({ a: true, b: true }, { a: true, b: false }, { a: true, b: false }, none)).toEqual({});
    expect(stillToSave({ a: true, b: true }, { a: false, b: false }, { a: true, b: false }, none)).toEqual({ a: true });
    expect(stillToSave({ a: true, c: true }, { a: true, c: true }, { a: true }, none)).toEqual({ c: true });
    // One that only an admin can have is never sent for a rep: it must not hold Save open.
    expect(stillToSave({ a: true, c: true }, { a: true, c: true }, { a: true }, (k) => k === "c")).toEqual({});
    expect(read("client/src/pages/usip/Team.tsx")).toContain("const now = sent.memberId === editTarget?.memberId ? stillToSave(permsTouched, localPerms, sent.permissions, adminOnlyHere) : permsTouched;");
  });
});

it("a workspace switch opens the page afresh, so nothing ticked or open in one is left on screen in the next", () => {
  const ctx = readFileSync("client/src/contexts/WorkspaceContext.tsx", "utf8").replace(/\r\n/g, "\n");
  const clear = ctx.slice(ctx.indexOf("const clearWorkspaceData = "), ctx.indexOf("}, [queryClient]);"));
  expect(clear).toContain("setSwitches((n) => n + 1);");
  expect(ctx).toContain("return <Fragment key={switches}>{children}</Fragment>;");
  expect(ctx).toContain("switchTo, switches, isLoading, unreachable, retry };");
  // Counted, not the workspace's id: that goes from none to the first one while a page is already open.
  expect(ctx).toContain("const [switches, setSwitches] = useState(0);");
  const app = readFileSync("client/src/App.tsx", "utf8").replace(/\r\n/g, "\n");
  const page = app.slice(app.indexOf("function PageBoundary("), app.indexOf("function PageLoading("));
  expect(page).toContain("<FreshPerWorkspace>{children}</FreshPerWorkspace>");
});
