/**
 * A job title written another way is the same job (owner, 2026-12-29).
 *
 * "IT Director" was looked for, and compared, only as typed. Two of the
 * sources read it literally, so they never found a "Director of IT"; the
 * others did, and then the campaign's own score marked those people 17 points
 * down, which screened most of them out before anyone saw them.
 */
import { describe, expect, it } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { titleMatchLength, titleSpellings, titleWordings } from "@shared/jobTitles";
import { emptyCriteria } from "@shared/prospectSources";
import { contacts } from "../drizzle/schema";
import { crmTitleMatch, scoreIcpMatch } from "./areEngine";
import { titleVariants } from "./services/prospectSources/adapters/clugtm";
import { buildSearchFilters } from "./services/prospectSources/adapters/leadocean";
import { planSearchLeadsCalls } from "./services/prospectSources/adapters/warmysender";

describe("the wordings of a title", () => {
  it("keeps those typed first and as typed, then adds the other orders in the same capitals", () => {
    expect(titleWordings(["IT Director", "County Manager"])).toEqual(["IT Director", "County Manager", "Director of IT", "Director IT"]);
    expect(titleWordings(["Director of Finance"])).toEqual(["Director of Finance", "Director Finance", "Finance Director"]);
    expect(titleWordings(["Director, Finance"])).toEqual(["Director, Finance", "Director of Finance", "Finance Director"]);
    expect(titleWordings(["Risk Manager"])).toEqual(["Risk Manager", "Manager of Risk"]);
  });
  it("reads VP and Vice President as one", () => {
    const vp = titleWordings(["VP of Finance"]);
    for (const t of ["VP Finance", "Finance VP", "Vice President of Finance", "Vice President Finance"]) expect(vp, t).toContain(t);
    expect(titleWordings(["Vice President of Finance"])).toContain("VP Finance");
    for (const t of ["Vice President, Finance", "Senior VP Finance and Tax", "VP - Finance"]) expect(titleMatchLength(t, vp), t).toBeGreaterThan(0);
    expect(titleMatchLength("VP of Sales", vp)).toBe(0);
  });
  it("leaves a rank or a place where it is", () => {
    for (const t of ["County Manager", "Assistant County Manager", "Executive Director", "Senior Vice President", "Chief Financial Officer", "Director", "CFO"]) expect(titleWordings([t]), t).toEqual([t]);
  });
  it("adds nothing to a list that already has them, and drops blanks and repeats", () => {
    const once = titleWordings(["IT Director", "VP of Finance", "Superintendent of Schools", "Risk Manager"]);
    expect(titleWordings(once)).toEqual(once);
    expect(titleWordings(["", "  ", "CFO", "CFO"])).toEqual(["CFO"]);
  });
  it("adds the comma for a search that reads one", () => {
    expect(titleSpellings(["Finance Director"])).toEqual(["Finance Director", "Director of Finance", "Director Finance", "Director, Finance"]);
    expect(titleSpellings(["County Manager"])).toEqual(["County Manager"]);
  });
});

describe("what each source is asked", () => {
  const criteria = (jobTitles: string[]) => ({ ...emptyCriteria(), jobTitles });
  it("one that reads the words in order gets every wording", () => {
    expect(buildSearchFilters(criteria(["Finance Director", "CFO"]), ["verified"], 2, null).filters.title).toEqual(["Finance Director", "CFO", "Director of Finance", "Director Finance"]);
  });
  it("one that wants the exact title gets them in proper capitals, with the comma too", () => {
    expect(titleVariants(["finance director"])).toEqual(["finance director", "Finance Director", "Director of Finance", "Director Finance", "Director, Finance"]);
    expect(titleVariants(["IT Director"])).toEqual(["IT Director", "It Director", "Director of IT", "Director IT", "Director, IT"]);
  });
  it("one that takes a title at a time is asked the typed ones first", () => {
    const schema = { properties: { jobTitle: { type: "string" }, limit: { type: "number" }, page: { type: "number" } } };
    const typed = ["Finance Director", "CFO", "Clerk"];
    const p = planSearchLeadsCalls(criteria(typed), schema, 50, null);
    expect(p.calls.map((c) => c.args.jobTitle)).toEqual([...typed, "Director of Finance", "Director Finance"]);
    // Nothing to turn round: still one search.
    expect(planSearchLeadsCalls(criteria(["CFO"]), schema, 50, null)).toMatchObject({ titleWalk: null, calls: [{ args: { jobTitle: "CFO" } }] });
  });
});

describe("a campaign's first score", () => {
  const icp = { titles: ["IT Director", "VP of Finance"], industries: [], geos: [], keywords: [] };
  const score = (title: string) => scoreIcpMatch({ title }, icp);
  it("is the same whichever way round the title is", () => {
    const typed = score("IT Director");
    for (const t of ["Director of IT", "Director, IT", "Deputy Director of IT Services", "Vice President, Finance", "Finance VP"]) expect(score(t), t).toBe(typed);
  });
  it("is still lower for another job that shares a word", () => {
    for (const t of ["Director of Sales", "Director of Item Control", "VP of Sales"]) expect(score(t), t).toBeLessThan(score("IT Director"));
    expect(score("Teller")).toBeLessThan(score("Director of Sales"));
  });
});

describe("the CRM people a campaign asks for", () => {
  const like = (titles: string[]) => {
    const params = new MySqlDialect().sqlToQuery(crmTitleMatch(titles).where(contacts.title)!).params as string[];
    return (title: string) => params.some((p) => new RegExp(`^${p.replace(/%/g, ".*")}$`, "i").test(title));
  };
  it("finds the title either way round, with or without the comma", () => {
    const m = crmTitleMatch(["Finance Director"]);
    const inSql = like(["Finance Director"]);
    for (const t of ["Finance Director", "Director of Finance", "Director, Finance", "Deputy Director of Finance and Tax"]) {
      expect(inSql(t), t).toBe(true);
      expect(m.fits(t), t).toBe(true);
    }
    for (const t of ["Director of Sales", "Finance Clerk"]) expect(inSql(t) || m.fits(t), t).toBe(false);
  });
  it("does not spend its page on a word that only ends the same", () => {
    // "Audit Director" ends in "IT Director": left out by the database, before the limit.
    expect(like(["Director of IT"])("Audit Director")).toBe(false);
    expect(like(["Director of IT"])("IT Director")).toBe(true);
    // One that only begins the same is dropped when the row is read.
    expect(crmTitleMatch(["IT Director"]).fits("Director of Item Control")).toBe(false);
    expect(crmTitleMatch(["IT Director"]).fits(null)).toBe(false);
  });
});
