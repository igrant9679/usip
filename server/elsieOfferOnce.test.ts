/**
 * Owner, 2026-12-08: "Stop the Elsie walkthrough card covering pages. Offer it
 * once per page, then fold it into the Elsie top-bar button."
 *
 * The card ("Elsie can walk you through this", bottom right) sat over People's
 * Next button and the cards on Home and Analytics, and came back on every page
 * load: what had been offered lived in a React ref, which a reload forgets.
 * Now the offered pages are kept in the browser per account, a page counts as
 * offered the moment its card is seen, and the tour stays one click away in
 * Elsie's drawer.
 *
 * The helper runs as it is (injected storage); the controller and drawer are
 * source pins, as the suite has no browser.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOfferedPages, markPageOffered, tourOffersKey } from "../client/src/lib/tourOffers";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function memoryStore() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v); },
  };
}

describe("offered pages are remembered across page loads", () => {
  it("a page marked offered is still offered when read back", () => {
    const s = memoryStore();
    expect(loadOfferedPages(7, s).has("people")).toBe(false);
    markPageOffered(7, "people", s);
    // A reload: a fresh read from the same storage.
    expect(loadOfferedPages(7, s).has("people")).toBe(true);
    expect(loadOfferedPages(7, s).has("home")).toBe(false);
  });

  it("each account has its own memory", () => {
    const s = memoryStore();
    markPageOffered(7, "people", s);
    expect(loadOfferedPages(8, s).has("people")).toBe(false);
    expect(tourOffersKey(7)).not.toBe(tourOffersKey(8));
  });

  it("marking twice stores the page once", () => {
    const s = memoryStore();
    markPageOffered(7, "home", s);
    markPageOffered(7, "home", s);
    expect(JSON.parse(s.m.get(tourOffersKey(7))!)).toEqual(["home"]);
  });

  it("damaged or refused storage forgets instead of throwing", () => {
    const s = memoryStore();
    s.m.set(tourOffersKey(7), "{not json");
    expect(loadOfferedPages(7, s).size).toBe(0);
    s.m.set(tourOffersKey(7), JSON.stringify({ people: true }));
    expect(loadOfferedPages(7, s).size).toBe(0);
    const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(() => markPageOffered(7, "people", refusing)).not.toThrow();
    expect(loadOfferedPages(7, null).size).toBe(0);
  });
});

describe("the controller offers each page once", () => {
  const elsie = read("client/src/components/usip/Elsie.tsx");
  const controller = elsie.slice(elsie.indexOf("export function ElsieController()"), elsie.indexOf("export function ElsiePageTour("));

  it("starts from what this account was already offered", () => {
    expect(controller).toContain("offered.current = loadOfferedPages(userId);");
    expect(controller).toContain("offered.current = userId !== undefined ? markPageOffered(userId, key)");
  });

  it("a page counts as offered as soon as its card is seen, not when it is answered", () => {
    expect(controller).toContain("const visible = canAsk && !!suggestion && !drawerOpen;");
    const effect = controller.slice(controller.indexOf("useEffect(() => {\n    if (!visible || !pageKey) return;"));
    expect(effect.slice(0, 200)).toContain("remember(pageKey);");
    // The card on screen stays answerable after it has been marked.
    expect(controller).toContain("(showing === pageKey || !offered.current.has(pageKey))");
    // ...but only on its own page: leaving resets it.
    expect(controller).toContain("useEffect(() => { setDismissed(false); setShowing(null); }, [pageKey]);");
  });

  it("starting the tour answers the card, so it does not return when the tour ends", () => {
    const begin = controller.slice(controller.indexOf("const begin = useCallback("), controller.indexOf("const dismiss = useCallback("));
    expect(begin).toContain("setDismissed(true);");
    expect(begin).toContain("remember(pageKey)");
  });

  it("both cards say where the tour is after its one showing", () => {
    expect(elsie).toContain("export const LATER_HINT = `Shown once per page. Later, it is under ${ELSIE_NAME} in the top bar.`;");
    expect((controller.match(/\{LATER_HINT\}/g) ?? []).length).toBe(2);
  });
});

describe("the page's tour lives in Elsie's drawer", () => {
  const elsie = read("client/src/components/usip/Elsie.tsx");
  const drawer = read("client/src/components/usip/AssistantDrawer.tsx");
  const strip = elsie.slice(elsie.indexOf("export function ElsiePageTour("));

  it("the drawer shows the strip above the chat", () => {
    const at = drawer.indexOf("<ElsiePageTour pageKey={pageKey} />");
    expect(at).toBeGreaterThan(-1);
    const chat = drawer.indexOf("<AssistantChat");
    expect(chat).toBeGreaterThan(at);
  });

  it("asks only when signed in, and not behind the Tour offers switch", () => {
    expect(strip).toContain("{ enabled: !!user && !!pageKey, retry: false, staleTime: 5 * 60_000 }");
    expect(strip).not.toContain("useElsieEnabled");
  });

  it("starting it closes the drawer first, then hands the tour to the engine", () => {
    const begin = strip.slice(strip.indexOf("const begin = async"));
    const close = begin.indexOf("assistantStore.close();");
    const start = begin.indexOf("startTour(full as unknown as Tour);");
    expect(close).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(close);
  });

  it("is absent when the page has no tour or one is running", () => {
    expect(strip).toContain("if (!tour || activeTour) return null;");
  });
});
