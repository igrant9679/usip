/**
 * A priority score counts one person's activity, not everyone's who shares a
 * number (owner, 2026-12-25: fix 8 of eight). Activity was read by the bare
 * id, so a meeting logged on contact 12 and on lead 12 both counted for the
 * person whose People row is 12, and their own contact's did not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { calculatePriorityForObject, personRecords } from "./services/scoring/priorityService";

const WS = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const met = (relatedType: string, relatedId: number, workspaceId = WS) =>
  rows("activities").push({ id: rows("activities").length + 1, workspaceId, type: "meeting", relatedType, relatedId, occurredAt: new Date() });
const engagement = async (id: number, kind: "person" | "company" = "person") => (await calculatePriorityForObject(WS, kind, id))?.engagementScore;

beforeEach(() => {
  h.db = makeSqlFakeDb({});
  // Person 12 has contact 40, a second contact 41 made from them, and lead 50.
  rows("prospects").push(
    { id: 12, workspaceId: WS, firstName: "Ann", lastName: "Lee", company: "Acme", email: "ann@acme.example", linkedContactId: 40, linkedLeadId: 50 },
    { id: 13, workspaceId: WS, firstName: "Bo", lastName: "Orr", company: "Beta", email: "bo@beta.example", linkedContactId: null, linkedLeadId: null },
  );
  rows("contacts").push(
    { id: 40, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", personProspectId: null },
    { id: 41, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@home.example", personProspectId: 12 },
    { id: 12, workspaceId: WS, firstName: "Cy", lastName: "Poe", email: "cy@other.example", personProspectId: null },
  );
  rows("leads").push({ id: 50, workspaceId: WS, email: "ann@acme.example", convertedContactId: null }, { id: 12, workspaceId: WS, email: "di@other.example", convertedContactId: null }, { id: 51, workspaceId: WS, email: "ann@acme.example", convertedContactId: 40 });
  rows("accounts").push({ id: 12, workspaceId: WS, name: "Dune" });
});

describe("whose activity counts", () => {
  it("not another person's who has the same number", async () => {
    met("contact", 12); met("lead", 12); met("account", 12); met("opportunity", 12);
    expect(await engagement(12)).toBe(0);
  });

  it("theirs, on whichever of their records it was logged", async () => {
    for (const [type, id] of [["prospect", 12], ["contact", 40], ["contact", 41], ["lead", 50], ["lead", 51]] as const) {
      rows("activities").length = 0;
      met(type, id);
      expect(await engagement(12), `${type} ${id}`).toBe(75);
      expect(await engagement(13), `${type} ${id}`).toBe(0);
    }
  });

  it("not another workspace's", async () => {
    met("prospect", 12, 4);
    expect(await engagement(12)).toBe(0);
  });

  it("a company's own, not that of the person who shares its number", async () => {
    met("prospect", 12); met("contact", 12);
    expect(await engagement(12, "company")).toBe(0);
    met("account", 12);
    expect(await engagement(12, "company")).toBe(75);
  });
});

describe("whether they are in a sequence", () => {
  const ready = async () => (await calculatePriorityForObject(WS, "person", 12))?.sequenceReadinessScore;

  it("as any of their records, and not as someone else's", async () => {
    const free = (await ready())!;
    rows("enrollments").push({ id: 1, workspaceId: WS, sequenceId: 1, contactId: 12, leadId: null, prospectId: null, status: "active" });
    expect(await ready()).toBe(free);
    Object.assign(rows("enrollments")[0], { contactId: 40 });
    expect(await ready()).toBeLessThan(free);
    Object.assign(rows("enrollments")[0], { status: "finished" });
    expect(await ready()).toBe(free);
  });
});

it("starting from a contact finds the person and their other records", async () => {
  expect(await personRecords(WS, "contact", 40)).toEqual({ prospectIds: [12], contactIds: [40, 41], leadIds: [50, 51] });
  expect(await personRecords(WS, "prospect", 13)).toEqual({ prospectIds: [13], contactIds: [], leadIds: [] });
});
