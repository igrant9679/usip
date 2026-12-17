/**
 * What Railway builds and starts still holds its load-bearing steps
 * (2026-12-14, the move off railway.toml).
 *
 * The recipe is the Dockerfile. None of this fails loudly by itself later:
 *  - without `drizzle-kit migrate` before the server, a deploy runs new code
 *    on an old database;
 *  - a VITE_* setting the Dockerfile doesn't name with ARG is silently empty
 *    in the built pages, however it is set on Railway;
 *  - a railway.toml that comes back beats Railway's dashboard until 1 January
 *    2027 and is ignored after it, so what it says would change by itself.
 *
 * The second half breaks the recipe on purpose, one step at a time, and
 * expects each break to be named: a check nobody has seen fail proves nothing.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
type Recipe = {
  dockerfile: string;
  packageJson: string;
  nodeVersion: string;
  ciYml: string;
  /** Config files Railway would still read, found at the root. */
  configFiles: string[];
  /** VITE_* names the pages are built with. */
  viteNames: string[];
};

const RETIRED = ["railway.toml", "railway.json", "nixpacks.toml", "nixpacks.json"];
const CMD = 'CMD ["npm", "run", "start:production"]';

function viteNamesIn(text: string): string[] {
  return [...text.matchAll(/%(VITE_\w+)%|import\.meta\.env\.(VITE_\w+)|import\.meta\.env\[["'](VITE_\w+)["']\]/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return /\.(html|tsx?|jsx?|mjs)$/.test(e.name) ? [p] : [];
  });
}

function problems(r: Recipe): string[] {
  const out: string[] = [];
  // Comments out, and lines that continue joined: what Docker runs.
  const lines = r.dockerfile
    .replace(/\r/g, "")
    .replace(/^\s*#.*\n/gm, "")
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l));

  const build = at(/^RUN pnpm build$/);
  const install = at(/^RUN pnpm install --frozen-lockfile$/);
  if (build < 0) out.push("the app is never built");
  if (install < 0) out.push("packages must be installed from the lockfile");
  if (lines.at(-1) !== CMD) out.push(`the last line must be ${CMD}`);
  if (at(/^ENTRYPOINT/) >= 0) out.push("an ENTRYPOINT would go in front of the start command");
  const prod = at(/NODE_ENV=production/);
  if (prod >= 0 && prod < Math.max(build, install)) out.push("NODE_ENV=production before the build drops drizzle-kit and vite");
  for (const name of new Set(r.viteNames)) {
    const arg = at(new RegExp(`^ARG ${name}(=|$)`));
    if (arg < 0 || arg > build) out.push(`${name} never reaches the build: add "ARG ${name}" before it`);
  }

  const start = (JSON.parse(r.packageJson).scripts as Record<string, string>)["start:production"];
  if (start !== "drizzle-kit migrate && NODE_ENV=production node dist/index.js") {
    out.push(`start:production must run the migrations, then the server; it says: ${start}`);
  }

  const major = r.nodeVersion.trim();
  if (!lines[0]?.startsWith(`FROM node:${major}-`)) out.push(`the image's Node isn't ${major} (.node-version)`);
  if (!new RegExp(`NODE_VERSION: "${major}"`).test(r.ciYml)) out.push(`CI's Node isn't ${major} (.node-version)`);
  for (const f of r.configFiles) out.push(`${f} is back`);
  return out;
}

const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const live: Recipe = {
  dockerfile: read("Dockerfile"),
  packageJson: read("package.json"),
  nodeVersion: read(".node-version"),
  ciYml: read(".github/workflows/ci.yml"),
  configFiles: RETIRED.filter((f) => existsSync(join(ROOT, f))),
  viteNames: [...sources(join(ROOT, "client")), ...sources(join(ROOT, "shared"))].flatMap((p) =>
    viteNamesIn(readFileSync(p, "utf8")),
  ),
};

describe("the deploy recipe", () => {
  it("builds, migrates and starts", () => {
    expect(problems(live)).toEqual([]);
  });

  it("really found the settings the pages are built with", () => {
    expect([...new Set(live.viteNames)].sort()).toEqual(["VITE_ANALYTICS_ENDPOINT", "VITE_ANALYTICS_WEBSITE_ID"]);
    expect(viteNamesIn('a(import.meta.env.VITE_A, import.meta.env["VITE_B"])')).toEqual(["VITE_A", "VITE_B"]);
  });

  const edit = (from: string, to: string) => {
    if (live.dockerfile.split(from).length !== 2) throw new Error(`not exactly once in the Dockerfile: ${from}`);
    return { dockerfile: live.dockerfile.replace(from, to) };
  };
  const breaks: [string, () => Partial<Recipe>, RegExp][] = [
    ["no build", () => edit("RUN pnpm build\n", ""), /never built/],
    ["a build only in a comment", () => edit("RUN pnpm build\n", "# RUN pnpm build\n"), /never built/],
    ["a loose install", () => edit("pnpm install --frozen-lockfile", "pnpm install"), /lockfile/],
    ["the server without the migrations", () => edit(CMD, 'CMD ["npm", "run", "start"]'), /last line/],
    ["something after the start command", () => edit(CMD, `${CMD}\nCMD ["node", "dist/index.js"]`), /last line/],
    ["an entrypoint", () => edit("WORKDIR /app", 'WORKDIR /app\nENTRYPOINT ["node"]'), /ENTRYPOINT/],
    ["production before the install", () => edit("WORKDIR /app", "WORKDIR /app\nENV NODE_ENV=production"), /drops drizzle-kit/],
    ["a lost analytics setting", () => edit("ARG VITE_ANALYTICS_ENDPOINT\n", ""), /VITE_ANALYTICS_ENDPOINT never/],
    ["a setting named after the build", () => ({
      ...edit("ENV NODE_ENV=production\n", "ENV NODE_ENV=production\nARG VITE_LATE\n"),
      viteNames: [...live.viteNames, "VITE_LATE"],
    }), /VITE_LATE never/],
    ["a new setting nobody named", () => ({ viteNames: [...live.viteNames, "VITE_NEW"] }), /VITE_NEW never/],
    ["another Node in the image", () => edit("FROM node:22-", "FROM node:24-"), /image's Node/],
    ["another Node in CI", () => ({ ciYml: live.ciYml.replace('NODE_VERSION: "22"', 'NODE_VERSION: "20"') }), /CI's Node/],
    ["migrations after the server", () => ({ packageJson: live.packageJson.replace("drizzle-kit migrate && NODE_ENV=production node dist/index.js", "NODE_ENV=production node dist/index.js && drizzle-kit migrate") }), /start:production must/],
    ["a migration that may fail", () => ({ packageJson: live.packageJson.replace("drizzle-kit migrate && NODE_ENV", "drizzle-kit migrate ; NODE_ENV") }), /start:production must/],
    ["railway.toml back", () => ({ configFiles: ["railway.toml"] }), /railway\.toml is back/],
  ];
  it.each(breaks)("notices %s", (_name, change, says) => {
    const found = problems({ ...live, ...change() });
    expect(found.join("\n")).toMatch(says);
  });
});
