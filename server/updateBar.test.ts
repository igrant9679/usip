/**
 * The update bar (2026-12-08, owner: "build the update bar"): a tab on an
 * older build than the server serves offers Reload, and never reloads itself.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MIN_GAP_MS, createBuildWatcher, entryScriptIn, isDismissed, runningEntry,
} from "../client/src/lib/buildCheck";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const page = (entry: string) => `<!doctype html><html><head><script type="module" crossorigin src="${entry}"></script></head><body><div id="root"></div></body></html>`;
const OLD = "/assets/index-Dgu5o7tp.js";
const NEW = "/assets/index-ClWyfnVN.js";

describe("which build", () => {
  it("reads the entry script from index.html and from the page's scripts", () => {
    expect(entryScriptIn(page(NEW))).toBe(NEW);
    expect(entryScriptIn('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
    expect(entryScriptIn("")).toBeNull();
    expect(runningEntry([null, "/assets/vendor-abc.js", "https://x.test/assets/index-Dgu5o7tp.js"])).toBe(OLD);
    expect(runningEntry(["/src/main.tsx", null])).toBeNull();
  });
});

describe("the watcher", () => {
  const setup = (running: string | null, served: () => Promise<string>) => {
    let t = 1_000_000;
    const fetchHtml = vi.fn(served);
    const onNewer = vi.fn();
    const w = createBuildWatcher({ running, fetchHtml, onNewer, now: () => t });
    return { w, fetchHtml, onNewer, advance: (ms: number) => { t += ms; } };
  };

  it("says nothing while the served build is the one running", async () => {
    const s = setup(OLD, async () => page(OLD));
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(1);
    expect(s.onNewer).not.toHaveBeenCalled();
  });

  it("reports a newer build once, then stops asking", async () => {
    const s = setup(OLD, async () => page(NEW));
    await s.w.check();
    expect(s.onNewer).toHaveBeenCalledWith(NEW);
    s.advance(MIN_GAP_MS * 10);
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(1);
    expect(s.onNewer).toHaveBeenCalledTimes(1);
  });

  it("asks at most once a minute", async () => {
    const s = setup(OLD, async () => page(OLD));
    await s.w.check();
    s.advance(MIN_GAP_MS - 1);
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(1);
    s.advance(1);
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(2);
  });

  it("does not ask twice at once (focus and visibility fire together)", async () => {
    let release!: (v: string) => void;
    const s = setup(OLD, () => new Promise<string>((r) => { release = r; }));
    const first = s.w.check();
    s.advance(MIN_GAP_MS * 2);
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(1);
    release(page(NEW));
    await first;
    expect(s.onNewer).toHaveBeenCalledWith(NEW);
  });

  it("a failed request or a page naming no build says nothing, and it tries again later", async () => {
    let answer: () => Promise<string> = async () => { throw new Error("offline"); };
    const s = setup(OLD, () => answer());
    await s.w.check();
    answer = async () => "<html>Bad gateway</html>";
    s.advance(MIN_GAP_MS);
    await s.w.check();
    expect(s.onNewer).not.toHaveBeenCalled();
    answer = async () => page(NEW);
    s.advance(MIN_GAP_MS);
    await s.w.check();
    expect(s.fetchHtml).toHaveBeenCalledTimes(3);
    expect(s.onNewer).toHaveBeenCalledWith(NEW);
  });

  it("is off where there is no built entry (development)", async () => {
    const s = setup(null, async () => page(NEW));
    await s.w.check();
    expect(s.fetchHtml).not.toHaveBeenCalled();
  });

  it("Later hides it for that build only", () => {
    expect(isDismissed(NEW, NEW)).toBe(true);
    expect(isDismissed("/assets/index-Newer123.js", NEW)).toBe(false);
    expect(isDismissed(NEW, null)).toBe(false);
  });
});

describe("the bar and the server", () => {
  it("every page has the bar: App mounts it beside the toasts", () => {
    const app = read("client/src/App.tsx");
    expect(app).toContain('import { UpdateBar } from "@/components/UpdateBar";');
    expect(app).toContain("<Toaster />\n              {/* \"Velocity was updated\": a tab on an older build offers Reload (2026-12-08). */}\n              <UpdateBar />\n              <Router />");
  });

  it("the bar reloads only when Reload is pressed", () => {
    const bar = read("client/src/components/UpdateBar.tsx");
    expect(bar.match(/reloadKeepingDrafts/g)).toHaveLength(2); // the import, and the button
    expect(bar).not.toContain("location.reload");
    expect(bar).toContain('<Button size="sm" onClick={reloadKeepingDrafts}>Reload</Button>');
    expect(bar).toContain("Velocity was updated. Reload to get the latest.");
    expect(bar).toContain('role="status"');
    expect(bar).toContain('{ cache: "no-store"');
  });

  it("index.html is never served from a cache, and / reaches it", () => {
    const vite = read("server/_core/vite.ts");
    const serve = vite.slice(vite.indexOf("export function serveStatic"));
    expect(serve).toContain("app.use(express.static(distPath, { index: false }));");
    const fallback = serve.slice(serve.indexOf('app.use("*"'));
    expect(fallback).toContain('res.setHeader("Cache-Control", "no-cache");\n    res.sendFile(path.resolve(distPath, "index.html"));');
  });
});
