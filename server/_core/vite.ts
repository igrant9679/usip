import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { fileURLToPath } from "url";

// import.meta.dirname is undefined in esbuild ESM bundles; derive it from import.meta.url instead
const __dirname =
  typeof import.meta.dirname === "string"
    ? import.meta.dirname
    : path.dirname(fileURLToPath(import.meta.url));

export async function setupVite(app: Express, server: Server) {
  // Dynamic imports — only used in development.
  // This prevents esbuild from statically inlining vite.config.ts (and all its
  // Vite plugins) into the production bundle, which crashes on Node < 21.2
  // because those plugins use import.meta.dirname internally.
  const { createServer: createViteServer } = await import("vite");
  const { default: viteConfig } = await import("../../vite.config");

  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        __dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  // In production, the esbuild bundle is at dist/index.js and the client
  // build is at dist/public/ (relative to the project root, i.e. one level
  // above __dirname which points to the dist/ directory).
  const distPath =
    process.env.NODE_ENV === "development"
      ? path.resolve(__dirname, "../..", "dist", "public")
      : path.resolve(__dirname, "public");

  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  serveBuild(app, distPath);
}

/** The client build, from the folder it was put in. */
export function serveBuild(app: Express, distPath: string) {
  // Every file under /assets is named after its content, so a browser may keep
  // it for good (2026-12-31). It asked again about each one on each visit, and
  // downloaded all of them again after each deploy: their check value came
  // from the time of the build. (A deploy still renames about six in ten:
  // files name each other, so one change passes on to those that use it.)
  app.use("/assets", express.static(path.join(distPath, "assets"), { index: false, redirect: false, immutable: true, maxAge: "1y" }));
  // One of another build is not here. It got index.html, as a page would.
  app.use("/assets", (_req, res) => {
    res.status(404).set("Cache-Control", "no-store").type("text/plain").send("This file belongs to another version of Velocity.");
  });

  // index.html is never served from a cache (2026-12-08): it names the build's
  // entry script, so a stale copy starts a tab on the previous build, and the
  // update bar (client/src/components/UpdateBar) compares against it.
  app.use(express.static(distPath, { index: false }));

  // fall through to index.html if the file doesn't exist
  app.use("*", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
