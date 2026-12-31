/**
 * Who a reply tells you to write to instead (2026-12-31).
 *
 * The sentences below are the shapes five real replies had, with made-up
 * people: an address written in the reply, and the name beside it.
 */
import { describe, expect, it } from "vitest";
import { namedInReply, ownWords, saysTheyLeft } from "./services/namedInReply";

const OWN = ["owner@ourfirm.example", "sales@mail.ourfirm.example"];
const read = (bodyText: string, over: Record<string, unknown> = {}) =>
  namedInReply({ fromEmail: "pat.lowe@hillside.example", fromName: "Pat Lowe", bodyText, bodyHtml: null, replyClass: "out_of_office", ...over } as never, OWN)
    .map((n) => [`${n.firstName} ${n.lastName}`.trim(), n.email]);
const referral = { replyClass: "person_referral" };

describe("the person a reply names", () => {
  it.each([
    ["Thank you for reaching out. Pat Lowe is no longer with the firm. Please reach out to Dana Reyes at dana.reyes@hillside.example for assistance.", "Dana Reyes", "dana.reyes"],
    ["I am no longer with Hillside High and cannot respond to your message. \nPlease direct any inquiries to Dana Reyes at dreyes@hillside.example\n[dreyes@hillside.example]\n\n\nThank you,\nPat", "Dana Reyes", "dreyes"],
    ["Until my replacement is found, I am only\nable to monitor this email intermittently. For immediate assistance, kindly\ncontact Dana Reyes at operations7@hillside.example\n[operations7@hillside.example].", "Dana Reyes", "operations7"],
    ["For urgent requests that cannot wait until I return, please contact CGMO, Dana Reyes at reyesdm@hillside.example.", "Dana Reyes", "reyesdm"],
    ["Contact Dana M. Reyes (Director of Finance) at dmr@hillside.example.", "Dana M. Reyes", "dmr"],
    ["Please contact Principal Dana van der Berg, dvdberg@hillside.example, instead.", "Dana van der Berg", "dvdberg"],
    ["Dr. Dana Reyes <dreyes@hillside.example> has taken over.", "Dana Reyes", "dreyes"],
    ["Dana Reyes has taken over from Lee Moss, her email is dreyes@hillside.example.", "Dana Reyes", "dreyes"],
    ["PLEASE CONTACT DANA REYES AT DREYES@HILLSIDE.EXAMPLE", "Dana Reyes", "dreyes"],
    ["Write to dreyes@hillside.example (Dana Reyes) while I'm away.", "Dana Reyes", "dreyes"],
  ])("%s", (text, name, local) => {
    const got = read(text);
    expect(got).toEqual([[expect.stringMatching(new RegExp(`^${name.replace("M. ", "(M\\.? )?")}$`, "i")), `${local}@hillside.example`]]);
  });

  it("keeps the sentence that named them", () => {
    const [n] = namedInReply({ fromEmail: "pat.lowe@hillside.example", fromName: "Pat Lowe", bodyHtml: null, replyClass: "out_of_office",
      bodyText: "I am away until Monday. For anything urgent, contact Dana Reyes at dreyes@hillside.example or call the front desk. Best, Pat" } as never, OWN);
    expect(n!.said).toBe("For anything urgent, contact Dana Reyes at dreyes@hillside.example or call the front desk.");
  });

  it("two people are two, and one address written twice is one", () => {
    expect(read("For finance write to Dana Reyes at dreyes@hillside.example, for programs to Kim Oduya at koduya@hillside.example or dreyes@hillside.example."))
      .toEqual([["Dana Reyes", "dreyes@hillside.example"], ["Kim Oduya", "koduya@hillside.example"]]);
  });

  it.each([
    ["a shared desk", "For urgent issues please contact $observability<observability@hillside.example>"],
    ["an office", "Please contact the Admissions Office at admoffice@hillside.example."],
    ["a shared inbox", "Dana Reyes can be reached at info@hillside.example."],
    ["press requests", "Media, press, and public relations requests can be directed to communications9@hillside.example. Please reach out to grants@hillside.example regarding grants."],
    ["the sender's own other address", "Kind regards,\nPat Lowe\nplowe@hillside.example"],
    ["the sender's own address", "Reach me, Pat Lowe, at pat.lowe@hillside.example when I return."],
    ["ourselves", "You wrote from Sam Carter at owner@ourfirm.example and Sam Carter at sam@ourfirm.example."],
    ["another company, in an away note", "I am at the summit with Dana Reyes at dreyes@vendor.example this week."],
    ["the email they answer", "Away until Monday.\n\nOn Mon, Nov 23, 2026 at 9:00 AM Sam Carter <sam@ourfirm.example> wrote:\nHi Pat, Dana Reyes at dreyes@hillside.example said hello."],
    ["an address with no name", "While I'm away write to dana.reyes@hillside.example."],
  ])("is not %s", (_n, text) => expect(read(text)).toEqual([]));

  it("in a reply that points elsewhere an address counts by itself, and its name is only offered when it is spelled there", () => {
    expect(read("Wrong person. Try dana.reyes@hillside.example.", referral)).toEqual([["Dana Reyes", "dana.reyes@hillside.example"]]);
    expect(read("Wrong person. Try dr77@hillside.example.", referral)).toEqual([["", "dr77@hillside.example"]]);
    expect(read("Wrong person. Try front.desk@hillside.example.", referral)).toEqual([["", "front.desk@hillside.example"]]);
    expect(read("Our agency handles this: Dana Reyes, dreyes@agency.example.", referral)).toEqual([["Dana Reyes", "dreyes@agency.example"]]);
  });

  it("a company named earlier in the sentence is not the person", () => {
    expect(read("I have moved to Acme Widgets so please send questions about invoices and orders to dr77@hillside.example.", referral)).toEqual([["", "dr77@hillside.example"]]);
  });

  it("reads HTML when there is no text, and a strange email quickly", () => {
    expect(read("", { bodyHtml: "<p>Please contact <b>Dana Reyes</b> at <a href='mailto:dreyes@hillside.example'>dreyes@hillside.example</a>.</p>" })).toEqual([["Dana Reyes", "dreyes@hillside.example"]]);
    const t = Date.now();
    for (const s of ["a".repeat(60_000), "A ".repeat(30_000), "\n \n".repeat(20_000), "On ".repeat(20_000), "x@".repeat(30_000), "Dana ".repeat(12_000) + "dreyes@hillside.example"]) { read(s, referral); saysTheyLeft(s, "Pat Lowe"); }
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("the quoted email is cut in every shape it comes in", () => {
    for (const mark of ["On Mon, Nov 23, 2026 at 9:00 AM Sam Carter\n<sam@ourfirm.example> wrote:", "-----Original Message-----", "________________________________", "From: Sam Carter <sam@ourfirm.example>"]) {
      expect(ownWords(`Mine.\n\n${mark}\nTheirs.`).trim(), mark).toBe("Mine.");
    }
    expect(ownWords("> theirs\nMine.")).toBe("Mine.");
  });
});

describe("the person we wrote to has left", () => {
  it.each([
    "I'm no longer with Hillside and this address will soon be deactivated.",
    "I am no longer with Hillside High and cannot respond.",
    "Please note that as of June 1, I have left my role as Director.",
    "As of June 1 I will no longer be with the firm.",
    "I’ve left the company.",
    "I have left the school for a new role.",
    "I no longer work at Hillside.",
    "I have retired. Best of luck!",
    "Pat Lowe is no longer with the firm.",
    "Ms. Lowe has left the organization.",
    "I am no longer part of Hillside and the project has a new lead.",
    "I am no longer associated with Hillside High.",
    "I no longer work for the district.",
    "I no longer work with the company.",
    "I'm no longer with the Hillside Board of Education.",
    "I am no longer with Hillside, please take me off your list.",
    "Pat Lowe is no longer part of the college.",
  ])("%s", (t) => expect(saysTheyLeft(t, "Pat Lowe")).toBe(true));

  it.each([
    "Lee Moss is no longer with the firm, I have taken over.",
    "I am no longer in the office this week.",
    "I have left the office for the day.",
    "I have left the school for the holidays and will answer in January.",
    "I've left the college early today.",
    "I left you a voicemail.",
    "We are no longer with that vendor.",
    // Something given up, not the job (2026-12-31): the address still works.
    "I'm no longer part of the purchasing committee, but Dana is.",
    "I am no longer part of this project.",
    "I'm no longer associated with the grants program.",
    "I no longer work with budgets.",
    "I no longer work with that team.",
    "I no longer work at the Dallas branch, I moved to Austin.",
    "I am no longer working at the moment you call.",
    "I'm no longer with that provider.",
    "I am no longer part of your mailing list.",
    "I'm no longer with your service, so please stop writing.",
    "I will no longer be part of the website task force.",
    "Pat Lowe is no longer part of the Purchasing Committee.",
    "Pat Lowe is no longer with the Hillside Working Group.",
    "Out until Monday.\n\nOn Mon, Nov 23, 2026 at 9:00 AM Sam <sam@ourfirm.example> wrote:\nI am no longer with Acme.",
  ])("not: %s", (t) => expect(saysTheyLeft(t, "Pat Lowe")).toBe(false));

  it("knows the name in either order", () => expect(saysTheyLeft("Pat Lowe is no longer with us.", "Lowe, Pat")).toBe(true));
});
