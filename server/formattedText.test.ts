/**
 * Formatted text shows as formatted (2027-01-01).
 *
 * `prose` stood on fourteen editors and previews from the first version, with no
 * CSS behind it: the typography plugin is in package.json and was never loaded.
 * Lists had no bullets, a heading was the size of the text and paragraphs ran
 * together, also on the proposal page a client opens. In the dark theme an
 * email's own dark text was black on black. And the email builder drew a saved
 * template without cleaning it, in a frame that ran its scripts as the reader.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMarkdown } from "../client/src/components/usip/ChatMarkdown";
import { briefPdfLine } from "./routers/accountBriefs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n).replace(/\\/g, "/");
  return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(p) ? [p] : [];
});
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const files = walk("client/src").map((f) => ({ f, src: code(read(f)) }));
const css = code(read("client/src/index.css"));

/** Each element that draws stored HTML: its opening tag, up to and past the HTML. */
const drawn = files
  .filter(({ f }) => !f.endsWith("/ui/chart.tsx"))
  .flatMap(({ f, src }) => Array.from(src.matchAll(/dangerouslySetInnerHTML=\{\{ __html: (.*?) \}\}/g), (m) => ({
    f, html: m[1]!, tag: src.slice(src.lastIndexOf("<div", m.index!), m.index!),
  })));

describe("the rules behind .prose", () => {
  const rule = (sel: string) => css.split(`.prose :where(${sel}) {`)[1]?.split("}")[0] ?? "";
  it("lists have bullets and numbers, and stand in", () => {
    expect(rule("ul")).toContain("list-style: disc");
    expect(rule("ol")).toContain("list-style: decimal");
    expect(rule("ul, ol")).toMatch(/padding-inline-start: [\d.]+em/);
  });
  it("paragraphs stand apart and headings stand out", () => {
    expect(rule("p, ul, ol, blockquote, pre")).toMatch(/margin-block: 1em/);
    expect(rule("h1, h2, h3, h4, h5, h6")).toContain("font-weight: 700");
    const size = (h: string) => Number(/font-size: ([\d.]+)em/.exec(rule(h))?.[1]);
    expect(size("h1")).toBeGreaterThan(size("h2"));
    expect(size("h2")).toBeGreaterThan(size("h3"));
    expect(size("h3")).toBeGreaterThan(1);
  });
  it("links and quotes look like links and quotes", () => {
    expect(rule("a[href]")).toContain("text-decoration: underline");
    expect(rule("a[href]")).toContain("color: var(--primary-text)");
    expect(rule("blockquote")).toContain("border-inline-start");
  });
  it("the text starts at the top of its box, in the editor too", () => {
    expect(css).toMatch(/\.prose > :where\(:first-child\), \.prose > \.ProseMirror > :where\(:first-child\) \{ margin-block-start: 0; \}/);
  });
  it("a class of the plugin that isn't loaded does nothing, so none is written", () => {
    expect(files.filter(({ src }) => /prose-(sm|xs|base|lg|xl|invert)\b/.test(src)).map(({ f }) => f)).toEqual([]);
  });
});

describe("stored HTML", () => {
  it("is found (the checks below read something)", () => {
    expect(drawn.length).toBeGreaterThanOrEqual(16);
  });
  it("is drawn with those rules, everywhere but the thumbnail of a saved section", () => {
    const bare = drawn.filter((d) => !/["\s]prose[\s"]/.test(d.tag));
    expect(bare.map((d) => `${d.f} ${d.html}`)).toEqual([
      "client/src/pages/usip/EmailBuilder.tsx sanitizeEmailHtml(section.previewHtml)",
      // No page opens this one any more (the sequence editor took its place).
      'client/src/pages/usip/Sequences.tsx sanitizeEmailHtml(step.body ?? "")',
    ]);
  });
  it("is cleaned first", () => {
    const raw = drawn.filter((d) => !/^sanitizeEmailHtml\(/.test(d.html)).map((d) => `${d.f} ${d.html}`);
    // These four are handed a body that was cleaned where the previews are put together.
    expect(new Set(raw)).toEqual(new Set(["client/src/components/usip/EmailClientPreview.tsx bodyHtml"]));
    expect(read("client/src/components/usip/EmailClientPreview.tsx")).toContain("const bodyHtml = sanitizeEmailHtml(");
  });
  it("runs nothing in a preview frame", () => {
    const frames = files.flatMap(({ f, src }) => Array.from(src.matchAll(/<iframe\b[\s\S]*?\/>/g), (m) => ({ f, tag: m[0] }))).filter((x) => x.tag.includes("srcDoc="));
    expect(frames.map((x) => x.f).sort()).toEqual(["client/src/pages/usip/EmailBuilder.tsx", "client/src/pages/usip/ProposalDetail.tsx"]);
    for (const x of frames) expect(x.tag, x.f).toContain('sandbox=""');
  });
});

describe("an email, and a client's page, stay on white in the dark theme", () => {
  it(".paper has the words, links and rules that go with white", () => {
    const paper = css.split(".paper {")[1]!.split("}")[0]!;
    expect(paper).toContain("background: #fff");
    expect(paper).toContain("color: #1a1a1a");
    expect(paper).toContain("--primary-text: #007058");
    expect(paper).toMatch(/--border: #[0-9a-f]{6}/);
  });
  it("is under every one of them", () => {
    for (const f of ["components/usip/EmailClientPreview.tsx", "components/usip/emails/DraftEditorTools.tsx", "pages/ProposalPortal.tsx", "pages/usip/Mailbox.tsx", "pages/usip/SequenceEditor.tsx"]) {
      const here = drawn.filter((d) => d.f === `client/src/${f}`);
      expect(here.length, f).toBeGreaterThan(0);
      for (const d of here) expect(d.tag, f).toMatch(/className="paper prose /);
    }
    expect(read("client/src/pages/ProposalPortal.tsx")).toContain('<div className="paper prose text-sm text-gray-700"><Streamdown>');
  });
  it("is under each block of the email builder, which shows the whole of it", () => {
    const sheet = read("client/src/pages/usip/EmailBuilder.tsx").split("{renderPreview()}")[0]!.split("<div").pop()!;
    expect(sheet).toContain("paper ");
    expect(sheet).not.toMatch(/max-h-/);
  });
});

describe("text the AI wrote in Markdown", () => {
  const brief = "## Company Overview\n\nRuns 40 schools.\n\n## Next steps ##\n- **Sam**: signs\n- Call\n\n1. Send it\n#1 in the county";
  it("an account brief shows headings, bullets and bold words, no marks", () => {
    const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: brief }));
    expect(html).toMatch(/<p class="[^"]*font-semibold[^"]*">Company Overview<\/p>/);
    expect(html).toMatch(/<p class="[^"]*font-semibold[^"]*">Next steps<\/p>/);
    expect(html).toMatch(/<ul[^>]*><li><strong[^>]*>Sam<\/strong>: signs<\/li><li>Call<\/li><\/ul>/);
    // A "#" that belongs to the words stays.
    expect(html).toContain("<p>#1 in the county</p>");
    expect(html).not.toContain("##");
    const panel = read("client/src/components/usip/company/AccountBriefPanel.tsx");
    expect(panel).toContain("<ChatMarkdown text={streamingContent} />");
    expect(panel).toContain("<ChatMarkdown text={brief.content} />");
  });
  it("the brief's PDF prints the words without the marks", () => {
    expect(briefPdfLine("**Sam Reed**: signs the *budget*")).toBe("Sam Reed: signs the budget");
    expect(briefPdfLine("* **Two** schools")).toBe("- Two schools");
    expect(briefPdfLine("### Risks")).toBe("## Risks");
    expect(briefPdfLine("2 * 3 * 4 and [the report](https://example.com/r)")).toBe("2 * 3 * 4 and the report (https://example.com/r)");
    expect(read("server/routers/accountBriefs.ts")).toContain("const line = briefPdfLine(written);");
  });
  it("a proposal section by AI looks like one written by hand, and so does a meeting's summary", () => {
    const lazy = read("client/src/components/usip/LazyStreamdown.tsx");
    expect(lazy).toContain("<Renderer components={PLAIN}>{children}</Renderer>");
    for (const tag of ["h1", "h2", "h3", "h4", "ul", "li"]) expect(lazy).toContain(`${tag}: ({ children }: Part) => <${tag}>{children}</${tag}>,`);
    expect(lazy).toContain("<ol start={start}>{children}</ol>");
    for (const { f, src } of files) {
      for (const m of src.matchAll(/<Streamdown>/g)) expect(src.slice(0, m.index!).split("<div").pop(), f).toMatch(/["\s]prose[\s"]/);
    }
  });
});
