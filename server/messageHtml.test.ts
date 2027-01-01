/**
 * A note typed beside a proposal reaches the client as it was written
 * (2027-01-01). It came from the formatted editor and was escaped like plain
 * text, so the client read "<p>Lovely to talk today.</p>".
 */
import { describe, expect, it } from "vitest";
import { messageHtml } from "@shared/messageHtml";
import { proposalShareEmailHtml } from "./services/proposalPortal";

describe("a typed note in an email", () => {
  it("keeps what the editor writes", () => {
    const note = '<p>Lovely to talk <strong>today</strong>.</p><ul><li><p>The <em>plan</em></p></li></ul><p style="text-align: center">Ann &amp; co</p>';
    expect(messageHtml(note)).toBe('<p>Lovely to talk <strong>today</strong>.</p><ul><li><p>The <em>plan</em></p></li></ul><p style="text-align:center">Ann &amp; co</p>');
    expect(messageHtml('<p><a target="_blank" rel="noopener" class="x" href="https://maple.example/?a=1&amp;b=2">here</a></p>')).toBe('<p><a href="https://maple.example/?a=1&amp;b=2">here</a></p>');
  });
  it("writes a plain note as plain text, line by line", () => {
    expect(messageHtml(" Hi <img src=x onerror=alert(1)>\r\nThanks ")).toBe("Hi &lt;img src=x onerror=alert(1)&gt;<br>Thanks");
    expect([messageHtml(""), messageHtml(null), messageHtml("<p></p>"), messageHtml("<p><br></p>\n<p> </p>")]).toEqual(["", "", "", ""]);
  });
  it("lets nothing else through", () => {
    const out = (inside: string) => messageHtml(`<p>${inside}</p>`);
    expect(out("<img src=x onerror=alert(1)>a")).toBe("<p>a</p>");
    expect(out('<strong onclick="x()" style="position:fixed">a</strong>')).toBe("<p><strong>a</strong></p>");
    expect(out("<script>alert(1)</script>")).toBe("<p>alert(1)</p>");
    expect(out('<a href="java\tscript:alert(1)">a</a> <a href="https://ok.example">b</a>')).toBe('<p>a <a href="https://ok.example">b</a></p>');
    expect(out('<a href="https://ok.example/&quot;onmouseover=x">a</a>')).toBe('<p><a href="https://ok.example/&amp;quot;onmouseover=x">a</a></p>');
    expect(out("1 < 2 > 0")).toBe("<p>1 &lt; 2 &gt; 0</p>");
    expect(out("1 < 2 > 0 <svg/onload=x <b>c</b>")).not.toMatch(/<svg|<\/?(?!p>|b>)[a-z]/i);
    expect(out('<em title=">" onload="x">a</em>')).toBe("<p><em>a</em></p>");
  });
  it("goes into the email that way, and an empty editor adds nothing", () => {
    const email = (message: string) => proposalShareEmailHtml({ token: "t", workspaceName: "W", senderName: "S", greeting: "Ivy", title: "T", message }).html;
    expect(email("<p>Lovely to <b>talk</b>.</p>")).toMatch(/font-style:italic;color:#374151"><p>Lovely to <b>talk<\/b>\.<\/p><\/div>/);
    expect(email("<p></p>")).not.toContain("font-style:italic");
  });
});
