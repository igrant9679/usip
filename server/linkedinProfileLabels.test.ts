/**
 * "Full-time" is not a company (2026-12-28). LinkedIn shows several jobs at one
 * employer as a group, and read as one job the group's company is "Full-time"
 * or "9 yrs 10 mos" and its title is the employer's name. Live, two people were
 * listed as having changed jobs because of it.
 */
import { describe, expect, it } from "vitest";
import { isProfileLabel } from "./services/linkedinEnrichment/profileLabels";
import { mapSearchHitToProfile, mapUnipileProfileToVelocitySchema } from "./services/linkedinEnrichment/mapper";
import { buildSnapshot, detectChanges } from "./services/linkedinEnrichment/snapshot";
import { reengageBlocker } from "./services/linkedinEnrichment/jobChangeReengagement";

const profile = (jobs: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) =>
  mapUnipileProfileToVelocitySchema({ first_name: "Dana", last_name: "Reed", public_identifier: "danareed", work_experience: jobs, ...over } as never);

describe("which values are LinkedIn's labels", () => {
  it.each(["Full-time", "full time", "Part-time", "Permanent Full-time", "Contract Part-time", "9 yrs 10 mos", "1 yr", "3 mos", "2 years, 1 month", "Less than a year", "Full-time · 9 yrs 10 mos", "Contract · 2 yrs", "Self-employed · 4 mos"])("%s is one", (v) => {
    expect(isProfileLabel(v)).toBe(true);
  });
  // Typed by people as their company, or a company's real name.
  it.each(["Self-employed", "Freelance", "Contract", "Full-Time Fitness", "10 Years Younger", "3M", "24 Hour Fitness", "Full-time · Acme", "Part-Time CFO Partners", "Arvo Bank", "", "·"])("%s is not", (v) => {
    expect(isProfileLabel(v)).toBe(false);
  });
  it("nothing is not one", () => { expect(isProfileLabel(null)).toBe(false); expect(isProfileLabel(undefined)).toBe(false); });
});

describe("a group of jobs at one company", () => {
  it.each(["Full-time", "9 yrs 10 mos"])("reads the company off the title line when the company slot says %s", (label) => {
    const p = profile([{ company: label, title: "Harbor Bank", current: true }, { company: "Old Co", title: "Analyst", end: "2015-01" }]);
    expect(p.currentCompanyName).toBe("Harbor Bank");
    expect(p.currentTitle).toBeNull(); // which job they hold is not given; the title on file stays
    expect(p.experience[0]).toMatchObject({ company: "Harbor Bank", title: null, current: true });
    expect(p.experience[1]).toMatchObject({ company: "Old Co", title: "Analyst" });
  });
  it("reads the other field names the same way", () => {
    expect(profile([{ company_name: "Full-time", position: "Harbor Bank" }]).currentCompanyName).toBe("Harbor Bank");
  });
  it("a label in the current-company field gives way to the job list", () => {
    const jobs = [{ company: "Harbor Bank", title: "Director", current: true }];
    expect(profile(jobs, { current_company: "Full-time" }).currentCompanyName).toBe("Harbor Bank");
    expect(profile(jobs, { current_company: { name: "9 yrs 10 mos" } }).currentCompanyName).toBe("Harbor Bank");
  });
  it("a search result's label is no company", () => {
    expect(mapSearchHitToProfile({ name: "Dana Reed", company: "Full-time" }).currentCompanyName).toBeNull();
    expect(mapSearchHitToProfile({ name: "Dana Reed", company: "Harbor Bank" }).currentCompanyName).toBe("Harbor Bank");
  });
  it("an ordinary job, and one at a self-employed person's own company, are read as before", () => {
    expect(profile([{ company: "Self-employed", title: "Consultant", current: true }])).toMatchObject({ currentCompanyName: "Self-employed", currentTitle: "Consultant" });
  });
});

describe("no move is made of a label", () => {
  const director = profile([{ company: "Harbor Bank", title: "Director", current: true }]);
  const grouped = profile([{ company: "Full-time", title: "Harbor Bank", current: true }]);
  const company = (list: ReturnType<typeof detectChanges>) => list.filter((c) => c.fieldName === "current_company_name");

  it("the same employer shown as a group is not a change of company", () => {
    expect(company(detectChanges(buildSnapshot(director), grouped))).toEqual([]);
    expect(company(detectChanges(buildSnapshot(grouped), director))).toEqual([]);
  });
  it("a label saved as the company earlier makes the real name a first sighting", () => {
    const before = buildSnapshot({ ...director, currentCompanyName: "Full-time" });
    expect(company(detectChanges(before, director))).toEqual([expect.objectContaining({ oldValue: null, newValue: "Harbor Bank", firstObservation: true })]);
  });
  it("only the company is read this way: a headline that said Full-time still changes from it", () => {
    const before = buildSnapshot({ ...director, headline: "Full-time" });
    expect(detectChanges(before, { ...director, headline: "Banker" })).toEqual([expect.objectContaining({ fieldName: "linkedin_headline", oldValue: "Full-time", newValue: "Banker" })]);
  });
  it("a real move is still a move", () => {
    const next = profile([{ company: "Lakeside Credit Union", title: "Director", current: true }]);
    expect(company(detectChanges(buildSnapshot(director), next))).toEqual([expect.objectContaining({ oldValue: "Harbor Bank", newValue: "Lakeside Credit Union", firstObservation: false })]);
  });
  it("the changes already recorded offer no re-engagement", () => {
    expect(reengageBlocker("Full-time", "Harbor Bank")).toBe("incomplete_company_change");
    expect(reengageBlocker("9 yrs 10 mos", "Harbor Bank")).toBe("incomplete_company_change");
    expect(reengageBlocker("Harbor Bank", "Full-time")).toBe("new_company_not_an_employer");
    expect(reengageBlocker("Harbor Bank", "Lakeside Credit Union")).toBeNull();
  });
});
