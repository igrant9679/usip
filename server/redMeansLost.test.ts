/**
 * A red button means something is lost or stopped (2027-01-01).
 *
 * confirmAction's button is red unless told otherwise, and twenty questions
 * that only check, add or work something out ("Verify this address?", "Create
 * a task for each of 40 people?") had not told it. They looked just like a
 * delete, and red on everything teaches people to press red without reading.
 *
 * This reads every question in the client: one that says nothing about its
 * colour must name, on its button, what is lost.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const files = execSync("git ls-files --cached --others --exclude-standard client/src", { encoding: "utf8" }).split("\n").filter((f) => /\.tsx?$/.test(f) && !f.endsWith("usip/Common.tsx")); // Common has the dialog itself, and its examples

/** The first argument of each confirmAction / confirm({…}) call, by brace count. */
function questions(src: string): { line: number; body: string }[] {
  const out: { line: number; body: string }[] = [];
  for (const m of src.matchAll(/\bconfirm(?:Action)?\(\{/g)) {
    const start = m.index! + m[0].length - 1;
    let depth = 0;
    let i = start;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) break;
    }
    out.push({ line: src.slice(0, start).split("\n").length, body: src.slice(start, i + 1) });
  }
  return out;
}

/** What a button may say and be red: each takes something away, stops it, or gives up control of it. */
const LOSES = /\b(Delete|Remove|Disconnect|Unlink|Discard|Leave|Sign out|Stop|Exit|Cancel|Revoke|Reset|Archive|Undo|reject|Redraft|Transfer ownership|Full autonomy|Pause)\b/;

const all = files.flatMap((f) => questions(read(f)).map((q) => ({ ...q, at: `${f.split("/").pop()}:${q.line}` })));
const label = (body: string) => body.match(/confirmLabel:\s*([^\n]+)/)?.[1] ?? "";

describe("red only where something is lost", () => {
  it("finds the questions at all", () => {
    expect(all.length).toBeGreaterThan(80);
  });

  it("a question that says nothing about its colour names the loss on its button", () => {
    const wrong = all.filter((q) => !/\bdestructive\b/.test(q.body) && !LOSES.test(label(q.body)));
    expect(wrong.map((q) => `${q.at} ${label(q.body)}`)).toEqual([]);
  });

  it("no delete is dressed as harmless", () => {
    const wrong = all.filter((q) => /destructive:\s*false/.test(q.body) && /\b(Delete|Revoke|Disconnect)\b/.test(label(q.body).split("destructive")[0]));
    expect(wrong.map((q) => q.at)).toEqual([]);
  });

  it("the paid lookups, which every Verify goes through, are not red", () => {
    const spend = questions(read("client/src/components/usip/SpendPreview.tsx"));
    expect(spend).toHaveLength(1);
    expect(spend[0].body).toContain("destructive: false");
  });
});
