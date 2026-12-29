/**
 * stripNameCredentials rewrites people's NAMES, so a wrong answer here is
 * worse than a missed strip — half these cases exist to prove restraint.
 * The credentialed examples are the owner's list plus live workspace rows.
 */
import { describe, it, expect } from "vitest";
import { credentialForSurname, repairNamePair, stripNameCredentials } from "./enrichment/personName";

describe("stripNameCredentials", () => {
  it("strips the owner's example credentials", () => {
    expect(stripNameCredentials("Jane Doe, CPTM")).toBe("Jane Doe");
    expect(stripNameCredentials("Jane Doe, PMP")).toBe("Jane Doe");
    expect(stripNameCredentials("Jane Doe, MBA")).toBe("Jane Doe");
    expect(stripNameCredentials("Jane Doe, FACHE")).toBe("Jane Doe");
  });

  it("strips the live workspace rows this was built for", () => {
    // Ron's row rendered "Ron Flournoy, PSP" on the People page (2026-08-10).
    expect(stripNameCredentials("Ron Flournoy, PSP")).toBe("Ron Flournoy");
    // The areEngine comment's original example.
    expect(stripNameCredentials("Rachele Thomas, BSN, RN, CDAL")).toBe("Rachele Thomas");
  });

  it("works on a bare last-name part, the shape enrichment actually stores", () => {
    expect(stripNameCredentials("Flournoy, PSP")).toBe("Flournoy");
    expect(stripNameCredentials("Doe, MBA, PMP")).toBe("Doe");
  });

  it("strips chained and dotted credentials", () => {
    expect(stripNameCredentials("Jane Doe, MBA, PMP, CSM")).toBe("Jane Doe");
    expect(stripNameCredentials("Jane Doe, Ph.D.")).toBe("Jane Doe");
    expect(stripNameCredentials("John Smith, SHRM-CP")).toBe("John Smith");
  });

  it("strips space-form known credentials", () => {
    expect(stripNameCredentials("John Smith MBA")).toBe("John Smith");
    expect(stripNameCredentials("Jane Doe PhD")).toBe("Jane Doe");
    expect(stripNameCredentials("John Smith MBA PMP")).toBe("John Smith");
  });

  it("strips honorific prefixes", () => {
    expect(stripNameCredentials("Dr. Jane Doe")).toBe("Jane Doe");
    expect(stripNameCredentials("Dr Jane Doe")).toBe("Jane Doe");
  });

  it("keeps generational suffixes — they are the name", () => {
    expect(stripNameCredentials("Martin Luther King, Jr.")).toBe("Martin Luther King, Jr.");
    expect(stripNameCredentials("John Smith, III")).toBe("John Smith, III");
  });

  it("never mangles a Last, First import", () => {
    expect(stripNameCredentials("Doe, Jane")).toBe("Doe, Jane");
  });

  it("keeps surnames that collide with degree tokens", () => {
    // "Ma"/"Ba" are real surnames; "MA"/"BA" are degrees. Case decides.
    expect(stripNameCredentials("Jane Ma")).toBe("Jane Ma");
    expect(stripNameCredentials("Amadou Ba")).toBe("Amadou Ba");
    expect(stripNameCredentials("Jane Doe, MA")).toBe("Jane Doe");
  });

  it("leaves all-caps names alone — caps alone prove nothing about a lone name", () => {
    expect(stripNameCredentials("JANE DOE")).toBe("JANE DOE");
  });

  it("never strips to empty", () => {
    expect(stripNameCredentials("MBA")).toBe("MBA");
    expect(stripNameCredentials("PMP, MBA")).toBe("PMP");
  });

  it("null-in, null-out", () => {
    expect(stripNameCredentials(null)).toBeNull();
    expect(stripNameCredentials(undefined)).toBeNull();
    expect(stripNameCredentials("   ")).toBeNull();
  });

  it("keeps honorific-only strings intact", () => {
    expect(stripNameCredentials("Dr.")).toBe("Dr.");
  });
});

describe("repairNamePair", () => {
  it("re-splits when a last-space import left the credential as the surname", () => {
    // Ron's live row after the first heal pass: the comma had stranded the
    // credential alone in lastName, where the single-field strip can't act.
    expect(repairNamePair("Ron Flournoy,", "PSP")).toEqual({ firstName: "Ron", lastName: "Flournoy" });
    expect(repairNamePair("Rachele Thomas", "CDAL")).toEqual({ firstName: "Rachele", lastName: "Thomas" });
  });

  it("known credentials only — an all-caps surname is not a credential", () => {
    // CDAL is in the list; LEE is somebody's name.
    expect(repairNamePair("Ron Flournoy", "LEE")).toEqual({ firstName: "Ron Flournoy", lastName: "LEE" });
  });

  it("leaves a single-word firstName pair alone — nothing safe to re-split", () => {
    expect(repairNamePair("Cher", "MBA")).toEqual({ firstName: "Cher", lastName: "MBA" });
  });

  it("strips both fields in the ordinary case", () => {
    expect(repairNamePair("Ron", "Flournoy, PSP")).toEqual({ firstName: "Ron", lastName: "Flournoy" });
    expect(repairNamePair("Dr. Jane", "Doe")).toEqual({ firstName: "Jane", lastName: "Doe" });
  });

  it("null-in, null-out", () => {
    expect(repairNamePair(null, null)).toEqual({ firstName: null, lastName: null });
  });
});

/* A source cut "Jon D. Pine, ICMA-CM" into Jon and Icma (seen 2026-12-28). */
describe("credentialForSurname", () => {
  const pair = (first: string | null, last: string | null, email: string | null = null) => {
    const r = credentialForSurname(first, last, email);
    return r && [r.firstName, r.lastName];
  };

  it("takes the surname from an address that spells it out, however the first name is shortened", () => {
    for (const email of ["jonathan.pine@elm.example", "jon.pine@elm.example", "j.pine@elm.example", "J_Pine2@elm.example", "jonathan.d.pine+news@elm.example"])
      expect(pair("Jonathan", "Icma", email), email).toEqual(["Jonathan", "Pine"]);
    expect(pair("Jon", "MBA", "jonathan.pine-fir@elm.example")).toEqual(["Jon", "Pine-Fir"]);
    expect(pair("JONATHAN D.", "ICMA-CM", "jonathan.mcpine@elm.example")).toEqual(["Jonathan", "McPine"]);
  });

  it("leaves it blank rather than guess", () => {
    // "jdpine" may be D. Pine or Dpine, and "johnston" is no John Ston.
    for (const email of ["jpine@elm.example", "jdpine@elm.example", "jonathanpine@elm.example", "info.pine@elm.example", "jonathan.elm.pine@elm.example", "jonathan.d.e.pine@elm.example", "jonathan.p@elm.example", "jonathan@elm.example", "", null])
      expect(pair("Jonathan", "Icma", email), String(email)).toEqual(["Jonathan", ""]);
    expect(pair("Jonathan D.", "PMP")).toEqual(["Jonathan", ""]);
    for (const last of ["Cfm", "Mbcs", "DrPH", "Ph.D.", "SHRM-CP"]) expect(pair("Jonathan", last), last).toEqual(["Jonathan", ""]);
  });

  it("says what the source sent, and where the name is from", () => {
    expect(credentialForSurname("Jon", "Icma", null)!.note).toBe('The source sent "Icma" as the last name, which is a credential. Their last name is missing.');
    expect(credentialForSurname("Jon", "Icma", "jon.pine@elm.example")!.note).toMatch(/This one is from their email address\.$/);
  });

  it("leaves a real surname alone, one that looks like a credential included", () => {
    for (const last of ["Ma", "Do", "Ba", "Safe", "Cisa", "Lee", "Pine", "Pine, PMP", "Ng", "IT", "", null]) expect(pair("Ann", last, "ann.fir@elm.example"), String(last)).toBeNull();
    // Their own address says so.
    expect(pair("Ann", "Mpa", "ann.mpa@elm.example")).toBeNull();
    // The surname is in the first name, which repairNamePair puts right.
    expect(pair("Ann Fir", "PMP", "ann.fir@elm.example")).toBeNull();
    expect(pair(null, "PMP")).toBeNull();
  });

  it("knows local government's credentials beside a name too", () => {
    expect(stripNameCredentials("Jon Pine, Icma-Cm")).toBe("Jon Pine");
    expect(stripNameCredentials("Jon Pine AICP")).toBe("Jon Pine");
  });
});

/**
 * The People "Name" rule (owner 2026-08-25): first + last only,
 * capitalization normalized. Same restraint philosophy — mixed-case tokens
 * are somebody's own casing and must survive untouched.
 */
import { normalizePersonNamePair } from "./enrichment/personName";

describe("normalizePersonNamePair", () => {
  it("title-cases shapeless tokens (ALL-CAPS and all-lowercase)", () => {
    expect(normalizePersonNamePair("JOHN", "SMITH")).toEqual({ firstName: "John", lastName: "Smith" });
    expect(normalizePersonNamePair("mary", "jones")).toEqual({ firstName: "Mary", lastName: "Jones" });
  });

  it("never touches mixed-case tokens — that shape is deliberate", () => {
    expect(normalizePersonNamePair("Ronald", "McDonald")).toEqual({ firstName: "Ronald", lastName: "McDonald" });
    expect(normalizePersonNamePair("Leonardo", "DiCaprio")).toEqual({ firstName: "Leonardo", lastName: "DiCaprio" });
  });

  it("re-caps apostrophe/hyphen segments and the Mc prefix", () => {
    expect(normalizePersonNamePair("SEAN", "O'BRIEN")).toEqual({ firstName: "Sean", lastName: "O'Brien" });
    expect(normalizePersonNamePair("ann", "smith-jones")).toEqual({ firstName: "Ann", lastName: "Smith-Jones" });
    expect(normalizePersonNamePair("ronald", "mcdonald")).toEqual({ firstName: "Ronald", lastName: "McDonald" });
  });

  it("keeps surname particles lowercase — but a particle AS the surname capitalizes", () => {
    expect(normalizePersonNamePair("ANA", "VAN DER BERG")).toEqual({ firstName: "Ana", lastName: "van der Berg" });
    expect(normalizePersonNamePair("maria", "de la cruz")).toEqual({ firstName: "Maria", lastName: "de la Cruz" });
    // Vietnamese surnames: the particle list must not LOWERCASE a real
    // surname — "le" as the final token capitalizes. (ALL-CAPS "LE" instead
    // falls under the two-letter undecidability rule below and stays put.)
    expect(normalizePersonNamePair("thanh", "le")).toEqual({ firstName: "Thanh", lastName: "Le" });
    expect(normalizePersonNamePair("thanh", "LE")).toEqual({ firstName: "Thanh", lastName: "LE" });
  });

  it("firstName keeps only its first token — middles drop, per the rule", () => {
    expect(normalizePersonNamePair("John A.", "Smith")).toEqual({ firstName: "John", lastName: "Smith" });
    expect(normalizePersonNamePair("Mary Ann", "Smith")).toEqual({ firstName: "Mary", lastName: "Smith" });
  });

  it("splits a whole name stored in firstName: first token / last token", () => {
    expect(normalizePersonNamePair("John Smith", "")).toEqual({ firstName: "John", lastName: "Smith" });
    expect(normalizePersonNamePair("John Michael Smith", null)).toEqual({ firstName: "John", lastName: "Smith" });
  });

  it("lastName stays whole — multi-token surnames and generational suffixes ARE the name", () => {
    expect(normalizePersonNamePair("Bob", "Smith Jr")).toEqual({ firstName: "Bob", lastName: "Smith Jr" });
  });

  it("still strips credentials (built on repairNamePair)", () => {
    expect(normalizePersonNamePair("RACHELE", "THOMAS, BSN, RN, CDAL")).toEqual({ firstName: "Rachele", lastName: "Thomas" });
  });

  it("null-in, null-out; never empties a non-empty input", () => {
    expect(normalizePersonNamePair(null, null)).toEqual({ firstName: null, lastName: null });
    expect(normalizePersonNamePair("Cher", null).firstName).toBe("Cher");
  });

  it("initials stay upper — including healing a previously-botched 'W.b.'", () => {
    // Found on prod 2026-08-25: the first backfill run lowercased "W.B." to
    // "W.b.", and the shapeless gate then protected the damage as
    // "deliberate casing". Initials are checked BEFORE that gate.
    expect(normalizePersonNamePair("W.B.", "Warsame")).toEqual({ firstName: "W.B.", lastName: "Warsame" });
    expect(normalizePersonNamePair("W.b.", "Warsame")).toEqual({ firstName: "W.B.", lastName: "Warsame" });
    expect(normalizePersonNamePair("j.r.", "smith")).toEqual({ firstName: "J.R.", lastName: "Smith" });
  });

  it("Spanish particles: los/las stay down mid-surname", () => {
    // Found on prod 2026-08-25: "de los Santos" was raised to "de Los
    // Santos" because los/las were missing from the particle list.
    expect(normalizePersonNamePair("LENI", "de los santos")).toEqual({ firstName: "Leni", lastName: "de los Santos" });
  });

  it("a whole-name blob splits within its FIRST comma segment only", () => {
    // Prod 2026-08-25: taking the blob's last token minted "Michael Fellow"
    // out of "Michael H. Conn, CFtP, GFI Chartered Fellow". The tail
    // segments are junk the credential strip could not prove; the name
    // lives in segment one.
    expect(normalizePersonNamePair("Michael H. Conn, CFtP, GFI Chartered Fellow", ""))
      .toEqual({ firstName: "Michael", lastName: "Conn" });
  });

  it("dotless one/two-letter ALL-CAPS is undecidable — untouched", () => {
    // Prod 2026-08-25: "LJ" briefly became "Lj".
    expect(normalizePersonNamePair("LJ", "A.")).toEqual({ firstName: "LJ", lastName: "A." });
  });

  it("placeholder sentinels pass through untouched — garbage is not a name", () => {
    // Prod 2026-08-25: "<UNKNOWN>" was case-mangled to "<unknown>".
    expect(normalizePersonNamePair("<UNKNOWN>", "<UNKNOWN>"))
      .toEqual({ firstName: "<UNKNOWN>", lastName: "<UNKNOWN>" });
    expect(normalizePersonNamePair("(unknown)", "Smith").firstName).toBe("(unknown)");
  });
});
