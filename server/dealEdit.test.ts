/**
 * A deal can be changed after it is made (2027-01-01). Its name, amount, next
 * step and owner could only be given while making it, and since an amount may
 * be left empty then, there was no way to fill it in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dealAmount } from "../shared/money";
import { dealEditPatch } from "../client/src/lib/dealEdit";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const deal = { name: "Elm Trust", value: "0.00", nextStep: null, ownerUserId: 2 };
const box = (over: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: "Elm Trust", value: "", nextStep: "", ownerUserId: "2", ...over })) f.set(k, v);
  return f;
};

describe("what the Edit deal box sends", () => {
  it("nothing where nothing changed, whatever way the amount is written", () => {
    expect(dealEditPatch(box(), deal)).toEqual({});
    expect(dealEditPatch(box({ value: "1200" }), { ...deal, value: "1200.00" })).toEqual({});
    expect(dealEditPatch(box({ name: " Elm Trust ", nextStep: "Call " }), { ...deal, nextStep: "Call" })).toEqual({});
  });
  it("only what did", () => {
    expect(dealEditPatch(box({ value: "4500.5" }), deal)).toEqual({ value: 4500.5 });
    expect(dealEditPatch(box({ name: "Elm Trust, phase 2", nextStep: "Send the price list", ownerUserId: "3" }), deal))
      .toEqual({ name: "Elm Trust, phase 2", nextStep: "Send the price list", ownerUserId: 3 });
  });
  it("an amount or a next step taken out again", () => {
    expect(dealEditPatch(box(), { ...deal, value: "900", nextStep: "Call" })).toEqual({ value: 0, nextStep: null });
  });
  it("never an empty name, an owner nobody chose, or an amount its lines add up to", () => {
    expect(dealEditPatch(box({ name: "  ", ownerUserId: "" }), deal)).toEqual({});
    const noAmount = box(); noAmount.delete("value"); noAmount.delete("ownerUserId");
    expect(dealEditPatch(noAmount, { ...deal, value: "900" })).toEqual({});
  });
});

describe("the deal's page", () => {
  const page = read("client/src/pages/usip/OpportunityDetail.tsx"), dialog = read("client/src/components/usip/EditDealDialog.tsx");
  it("opens the box, and says when nobody knows the amount", () => {
    expect(page).toContain("onClick={() => setEditing(true)}><Pencil");
    expect(page).toContain("<EditDealDialog deal={o} lines={lineItems?.length ?? 0} onClose={() => setEditing(false)} />");
    expect(page).toContain("const amount = dealAmount(o.value);");
    expect([dealAmount("0.00"), dealAmount(null), dealAmount("4500.50"), dealAmount(1500, { compact: true })]).toEqual(["No amount yet", "No amount yet", "$4,500.50", "$1.5k"]);
    expect(page.match(/\{amount\}<\/Badge>/g)).toHaveLength(2);
    expect(page).toContain("Owner: <span");
  });
  it("leaves the amount to the lines where there are any, and offers no one who left", () => {
    expect(dialog).toContain("{lines > 0 ? (");
    expect(dialog).toContain("!m.deactivatedAt || m.userId === deal.ownerUserId");
    expect(dialog).toContain("void invalidateDealReads(utils)");
  });
});
