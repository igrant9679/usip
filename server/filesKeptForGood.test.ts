/**
 * The app's own files are kept by the browser until they change (2026-12-31).
 * They are named after their content, and were sent with "max-age=0" and a
 * check value made of the build's time: asked about on every visit, and
 * downloaded again after every deploy.
 */
import express from "express";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveBuild } from "./_core/vite";
import { isStaleChunkError } from "../client/src/components/ErrorBoundary";

let dir = "", server: Server, base = "";
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "velocity-build-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Velocity</title>");
  writeFileSync(join(dir, "favicon.ico"), "icon");
  writeFileSync(join(dir, "assets", "Home-AbCd1234.js"), "export default 1;");
  const app = express();
  serveBuild(app, dir);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => { server.close(() => r()); }); rmSync(dir, { recursive: true, force: true }); });

const get = async (path: string) => { const r = await fetch(base + path, { redirect: "manual" }); return { status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), body: await r.text() }; };

describe("the app's files", () => {
  it("one named after its content is kept for a year, without asking again", async () => {
    expect(await get("/assets/Home-AbCd1234.js")).toMatchObject({ status: 200, cache: "public, max-age=31536000, immutable", body: "export default 1;" });
  });

  it("one of another version is not found, and nobody remembers that; it isn't the start page", async () => {
    for (const path of ["/assets/Home-Gone0000.js", "/assets/Home-Gone0000.css", "/assets/", "/assets"]) {
      const g = await get(path);
      expect([path, g.status, g.cache]).toEqual([path, 404, "no-store"]);
      expect(g.type).toContain("text/plain");
      expect(g.body).not.toContain("<");
    }
  });

  it("the page that names them is asked for every time, at every address", async () => {
    for (const path of ["/", "/v2/home", "/v2/companies/12?tab=people", "/assetsreport"]) {
      expect(await get(path)).toMatchObject({ status: 200, cache: "no-cache", body: "<!doctype html><title>Velocity</title>" });
    }
  });

  it("a file that keeps its name is asked about, as before", async () => {
    expect(await get("/favicon.ico")).toMatchObject({ status: 200, cache: "public, max-age=0", body: "icon" });
  });
});

describe("what that rests on", () => {
  it("the build names every file after its content", () => {
    const config = readFileSync("vite.config.ts", "utf8");
    // Vite's own names carry a hash; a name given here must too.
    for (const m of config.matchAll(/(?:entry|chunk|asset)FileNames:\s*["'`]([^"'`]+)["'`]/g)) expect(m[1]).toContain("[hash");
    expect(config).not.toMatch(/assetsDir/);
  });
  it("a tab on an older version still recovers: a missing script is an error it knows", () => {
    // Chrome, Firefox and Safari, for a script that isn't found.
    for (const said of ["Failed to fetch dynamically imported module: https://x.example/assets/Home-Gone0000.js", "error loading dynamically imported module", "Importing a module script failed."]) {
      expect(isStaleChunkError(new Error(said))).toBe(true);
    }
    // What Safari said when it was given the start page instead: not one of them.
    expect(isStaleChunkError(new Error("'text/html' is not a valid JavaScript MIME type."))).toBe(false);
  });
});
