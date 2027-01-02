/**
 * knowledgeSite.ts — a whole website for the knowledge base, and the pages
 * that are in it kept up to date (owner, 2027-01-02: "make the knowledge base
 * … much more robust").
 *
 * A page was added one address at a time and read once. `sitePages` lists what
 * a site has, the pages that tell what is sold first, for a person to tick.
 * `rereadStalePages` reads each page again once a week: a changed one replaces
 * what was known from it, and one that doesn't answer leaves it as it was.
 */
import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import { knowledgeDocuments, workspaces } from "../../drizzle/schema";
import { MEDIUM_INTENT } from "@shared/pageIntent";
import { getDb } from "../db";
import { htmlToText, rereadPage } from "./knowledgeBase";
import { getRobots, isAllowedByRobots } from "./scraper/companySite";
import { safeFetch } from "./scraper/ssrfGuard";

export type SitePage = {
  url: string;
  label: string;
  /** One that usually tells what is sold: a price list, a feature, a question answered. */
  likely: boolean;
};

const MAX_PAGES = 60;
const MAX_MAPS = 5;
/** Of a folder with a page for each listing, post or place: a few, and never first. */
const MAX_OF_A_KIND = 5;
const MAX_TEXT = 3 * 1024 * 1024;
const REREAD_AFTER_MS = 7 * 86_400_000;
const REREAD_AT_ONCE = 20;

/** Beside the pages where a visitor looks at what is sold (shared/pageIntent.ts), those that tell about it. */
const TELLS = /pric|plan|faq|question|how-we|secur|support|about|success|industr|compar|why|benefit|integrat|onboard|implement|\/for-/;
const tellsWhatIsSold = (path: string) => MEDIUM_INTENT.test(path) || TELLS.test(path);
const LATER = /\b(blog|news|event|press|media|privacy|cookie|terms|legal|career|job|author|resources?)\b/;
const NEVER = /\/(tag|category|author|feed|page|cart|checkout|login|log-in|signin|sign-in|signup|sign-up|register|account|my-account|search|wp-[a-z]+|cdn-cgi)(\/|$)|\.(jpe?g|png|gif|svg|webp|ico|css|js|json|xml|zip|mp4|mp3|webm|docx?|xlsx?|pptx?)$/i;

const siteOf = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");

/** An address of this site, written one way; null for another site's, a file or a page nobody reads. */
function pageOn(site: string, href: string, base: string): URL | null {
  let u: URL;
  try { u = new URL(href, base); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || siteOf(u) !== site || NEVER.test(u.pathname)) return null;
  u.hash = ""; u.search = "";
  return u;
}
/** The same page, with or without www, http or a slash at the end. */
export const pageKey = (url: string): string => {
  try { const u = new URL(url); return `${siteOf(u)}${u.pathname.replace(/\/+$/, "").toLowerCase()}`; } catch { return url; }
};

async function textOf(url: string): Promise<{ text: string; at: string } | null> {
  try {
    const res = await safeFetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; VelocityKnowledgeBot/1.0)", Accept: "text/html,application/xml;q=0.9,*/*;q=0.5" }, signal: AbortSignal.timeout(12_000) });
    return res.ok ? { text: (await res.text()).slice(0, MAX_TEXT), at: res.url || url } : null;
  } catch {
    return null;
  }
}

/** What a link is called: its first line, so a menu's "Features" without the sentence under it. */
const labelOf = (html: string) => html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "<i>").replace(/<\/?(b|strong|em|i|u|mark|small|sup|sub|wbr)\b[^>]*>/gi, "")
  .split(/<[^>]+>/).map((l) => htmlToText(l).text.replace(/\s+/g, " ").trim()).find((l) => l.length >= 3) ?? "";
/** "/solutions/for-schools/" reads "For schools". */
function named(u: URL): string {
  const last = decodeURIComponent(u.pathname.replace(/\/+$/, "").split("/").pop() ?? "").replace(/\.(html?|php|aspx?)$/i, "").replace(/[-_]+/g, " ").trim();
  return last ? last[0].toUpperCase() + last.slice(1) : "Home page";
}

/** The pages of one site, from its site map and the links on the page given. The ones that tell what is sold come first. Null: the page doesn't answer. */
export async function sitePages(start: string): Promise<SitePage[] | null> {
  const first = new URL(start), site = siteOf(first);
  const [page, map, robots] = await Promise.all([textOf(start), textOf(new URL("/sitemap.xml", first).toString()), getRobots(first.hostname)]);
  if (!page && !map) return null;
  const found = new Map<string, SitePage & { rank: number }>();
  const ofAKind = new Map<string, number>();
  const add = (u: URL | null, label: string, linked: boolean) => {
    if (!u || !isAllowedByRobots(robots, u.pathname)) return;
    const key = pageKey(u.toString());
    const was = found.get(key);
    if (was) { if (label && u.pathname !== "/" && was.label === named(u)) was.label = label; return; }
    const path = u.pathname.toLowerCase();
    const parts = path.split("/").filter(Boolean), home = !parts.length, later = LATER.test(path);
    // An article is called by its whole title, and a listing is one of many: neither is what is sold.
    const short = (parts.at(-1) ?? "").split(/[-_]+/).length <= 4 && label.length <= 50;
    if (!linked && parts.length > 1) {
      const folder = parts.slice(0, -1).join("/"), n = (ofAKind.get(folder) ?? 0) + 1;
      ofAKind.set(folder, n);
      if (n > MAX_OF_A_KIND) return;
    }
    const likely = home || (short && !later && tellsWhatIsSold(path) && (linked || parts.length === 1));
    found.set(key, { url: u.toString(), label: (!home && label) || named(u), likely, rank: home ? 0 : (later ? 40 : likely ? (linked ? 10 : 15) : linked ? 20 : short ? 25 : 30) + parts.length });
  };
  if (page) {
    add(pageOn(site, start, start), "", true);
    for (const m of page.text.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      // A part of a page: what it is called says nothing about the whole of it.
      const label = m[1].includes("#") ? "" : labelOf(m[2]);
      if (m[1].startsWith("#")) continue;
      add(pageOn(site, m[1].replace(/&amp;/g, "&"), page.at), label.length >= 3 && label.length <= 80 && !/^(learn|read|see|find out|view)\b.*\bmore$|^(click )?here$/i.test(label) ? label : "", true);
    }
  }
  const locs = (xml: string) => Array.from(xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi), (m) => m[1].replace(/&amp;/g, "&"));
  if (map) {
    // A site map of site maps: those of pages and products before those of posts.
    const maps = /<sitemapindex/i.test(map.text)
      ? (await Promise.all(locs(map.text).filter((l) => { try { return siteOf(new URL(l)) === site; } catch { return false; } })
        .sort((a, b) => Number(LATER.test(a) || /post|tag|categor|author/.test(a)) - Number(LATER.test(b) || /post|tag|categor|author/.test(b)))
        .slice(0, MAX_MAPS).map(textOf))).flatMap((m) => (m ? [m.text] : []))
      : [map.text];
    for (const l of maps.flatMap(locs)) add(pageOn(site, l, start), "", false);
  }
  return Array.from(found.values()).sort((a, b) => a.rank - b.rank).slice(0, MAX_PAGES).map(({ url, label, likely }) => ({ url, label: label.slice(0, 120), likely }));
}

/** Pages nobody has read for a week, a few at a time and one after the other. Never throws. */
export async function rereadStalePages(now = new Date()): Promise<{ changed: number; same: number; failed: number }> {
  const done = { changed: 0, same: 0, failed: 0 };
  try {
    const db = await getDb();
    if (!db) return done;
    const before = new Date(now.getTime() - REREAD_AFTER_MS);
    const due = await db.select({ id: knowledgeDocuments.id, workspaceId: knowledgeDocuments.workspaceId, sourceUrl: knowledgeDocuments.sourceUrl, contentHash: knowledgeDocuments.contentHash })
      .from(knowledgeDocuments).innerJoin(workspaces, eq(workspaces.id, knowledgeDocuments.workspaceId))
      .where(and(
        eq(knowledgeDocuments.sourceType, "url"), eq(knowledgeDocuments.status, "ready"), eq(knowledgeDocuments.enabled, true), eq(knowledgeDocuments.keepFresh, true), isNull(workspaces.archivedAt),
        or(lt(knowledgeDocuments.triedAt, before), and(isNull(knowledgeDocuments.triedAt), lt(knowledgeDocuments.createdAt, before))),
      ))
      .orderBy(asc(knowledgeDocuments.triedAt), asc(knowledgeDocuments.id)).limit(REREAD_AT_ONCE);
    for (const d of due) done[await rereadPage(d, now)]++;
  } catch (e) {
    console.error("[Knowledge] reading pages again failed:", e);
  }
  return done;
}
