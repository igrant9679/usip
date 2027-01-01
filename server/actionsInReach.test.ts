/**
 * A row's buttons stay in reach (2027-01-01).
 *
 * At 1280 wide with the filters open, Campaigns was 1,107 px wide in a 752 px
 * space: Activate, Clone, Archive, Delete and Open were past the right edge,
 * with nothing to say they were there. Leads and the members of a workspace
 * had the same fault, and on a phone so did Sequences and Products. Now the
 * actions column is pinned to the right edge, and short: the one action used
 * most, and the rest in a menu. On a phone the lists are cards.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LIST_ACTIONS_TD, LIST_ACTIONS_TH, PINNED_ACTIONS } from "../client/src/components/usip/ListKit";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const between = (src: string, a: string, b: string) => {
  const i = src.indexOf(a);
  expect(i, a).toBeGreaterThan(-1);
  const j = src.indexOf(b, i + a.length);
  expect(j, b).toBeGreaterThan(-1);
  return src.slice(i, j);
};
const PAGES = "client/src/pages/usip";

describe("a table's actions are pinned to the right edge", () => {
  it("over what scrolls under them: pinned, and solid", () => {
    expect(PINNED_ACTIONS.split(" ")).toEqual(expect.arrayContaining(["sticky", "right-0", "whitespace-nowrap"]));
    for (const c of [LIST_ACTIONS_TH, LIST_ACTIONS_TD]) expect(c.split(" ")).toEqual(expect.arrayContaining(["sticky", "right-0"]));
    expect(LIST_ACTIONS_TH.split(" ")).toContain("bg-card");
    expect(LIST_ACTIONS_TD.split(" ")).toContain("bg-background");
  });

  it("every table with an Actions column does it, heading and cells", () => {
    const files = execSync("git ls-files --cached --others --exclude-standard client/src", { encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".tsx"));
    const found: string[] = [];
    for (const f of files) {
      const src = read(f);
      const heads = [...src.matchAll(/<th\b(?:[^>]|=>)*>(?:<span className="sr-only">)?Actions<\/(?:th|span)>/g)].map((m) => m[0]);
      if (heads.length === 0) continue;
      found.push(f.split("/").pop()!);
      for (const h of heads) expect(h, f).toMatch(/LIST_ACTIONS_TH|PINNED_ACTIONS/);
      expect((src.match(/<td className=\{(?:LIST_ACTIONS_TD|cn\((?:LIST_ACTIONS_TD|PINNED_ACTIONS))/g) ?? []).length, `${f}: one pinned cell per pinned heading`).toBe(heads.length);
    }
    expect(found.sort()).toEqual(["ARECampaigns.tsx", "LeadRouting.tsx", "Leads.tsx", "ListDetail.tsx", "Products.tsx", "SequencesV2.tsx", "Team.tsx"]);
  });
});

describe("few buttons, and the rest in a menu", () => {
  it("a campaign: start, pause or unarchive beside the menu; deleting is an admin's", () => {
    const src = read(`${PAGES}/ARECampaigns.tsx`);
    const actions = between(src, "const campaignActions = (c: CampaignRow) => (", "return (\n    <Shell");
    const [button, menu] = actions.split("<DropdownMenu>");
    expect(button.match(/<Button /g)).toHaveLength(3); // one of the three, by what the campaign is
    for (const call of ["unarchive.mutate({ id: c.id })", "campaignSwitch.pause(c.id)", "campaignSwitch.start(c)"]) expect(button).toContain(call);
    for (const call of ["clone.mutate({ id: c.id })", "archive.mutate({ id: c.id })", "navigate(`/are/campaigns/${c.id}`)"]) expect(menu).toContain(call);
    expect(between(menu, "{canDelete && (", "</DropdownMenuItem>")).toContain("deleteCampaign.mutate({ id: c.id })");
    expect(menu.match(/confirmAction\(\{/g)).toHaveLength(2); // Archive and Delete ask first, as before
    // The name is a link, so it opens in a new tab as the old Open button did.
    expect(between(src, "const campaignName = (", "const campaignBadges")).toContain("<Link href={`/are/campaigns/${c.id}`}");
  });

  it("a lead: Convert beside the menu, AI score in it", () => {
    const actions = between(read(`${PAGES}/Leads.tsx`), "const renderLeadActions = (", "</DropdownMenu>");
    const [button, menu] = actions.split("<DropdownMenu>");
    expect(button).toContain("setConvertingId(l.id)");
    expect(button).not.toContain("rescore");
    expect(menu).toContain("rescore.mutate({ leadId: l.id })");
  });

  it("a member: every action the row had is still there, for the same people", () => {
    const src = read(`${PAGES}/Team.tsx`);
    const cell = between(src, '<td className={cn(PINNED_ACTIONS, "bg-card px-3 py-2")}>', "                          </td>");
    const [button, menu] = cell.split("<DropdownMenu>");
    expect(button).toContain("{isAdmin && (");
    for (const call of ["reactivate.mutate(", "resendInvitation.mutate(", "openEdit(m)"]) expect(button).toContain(call);
    const item = (gate: string) => between(menu, gate, "</DropdownMenuItem>");
    expect(item("{!isInactive && editable && !inviteOpen && (")).toContain("setPwTarget(m)");
    expect(item("{!isInactive && missedPasswordStep && editable && (")).toContain("resendPasswordSetup.mutate(");
    expect(item("{!isInactive && editable && Number(m.mfaEnabled) === 1 && (")).toContain("resetMfa.mutate(");
    expect(item("{!isInactive && editable && (")).toContain("setDeactivateTarget(m)");
    expect(item("{editable && (")).toContain("setDeleteTarget(m)");
    const invited = between(menu, "{!isInactive && editable && inviteOpen && (", "{!isInactive && editable && !inviteOpen && (");
    expect(invited).toContain("openEdit(m)");
    expect(invited).toContain("copyInviteLink.mutate(");
    // The Deactivated column is empty unless deactivated people are shown.
    expect(src).toContain('{showInactive && <th className="px-3 py-2">Deactivated</th>}');
  });
});

describe("on a phone Campaigns and Sequences are cards", () => {
  it("with the table's own actions under them", () => {
    const campaigns = read(`${PAGES}/ARECampaigns.tsx`);
    expect(campaigns).toContain(") : phone ? (\n                // One card per campaign on a phone, with the row's own actions (2027-01-01).\n                <RecordCards");
    expect(campaigns).toContain("footer={campaignActions}");
    expect(campaigns).toContain("{campaignActions(c)}");
    const card = between(campaigns, "<RecordCards", "/>\n              ) : (");
    for (const n of ["prospectsDiscovered", "prospectsEnriched", "prospectsContacted", "prospectsReplied", "meetingsBooked"]) expect(card).toContain(`c.${n}.toLocaleString()`);
    const sequences = read(`${PAGES}/SequencesV2.tsx`);
    expect(sequences).toContain(") : phone ? (\n                // One card per sequence on a phone, with the row's own menu (2027-01-01).\n                <RecordCards");
    expect(sequences).toContain("footer={sequenceActions}");
    expect(sequences).toContain("{sequenceActions(s)}");
  });
});
