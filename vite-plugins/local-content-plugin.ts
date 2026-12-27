import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { Plugin } from "vite-plus";
import {
  cacheControlForPath,
  contentTypeForPath,
  parseByteRange,
} from "../worker/range.ts";

function resolveSafeFile(publishRoot: string, pathname: string): string | null {
  if (!pathname.startsWith("/c/")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const relative = decoded.slice(1); // strip leading '/'
  const resolved = path.resolve(publishRoot, relative);
  if (!resolved.startsWith(`${publishRoot}${path.sep}`)) return null;
  return resolved;
}

export function createLocalContentServer(publishRoot: string): http.Server {
  const normalizedRoot = path.resolve(publishRoot);

  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Method Not Allowed");
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const filePath = resolveSafeFile(normalizedRoot, url.pathname);
      if (!filePath) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Bad Request");
        return;
      }

      let stat: Awaited<ReturnType<typeof fs.stat>>;
      try {
        stat = await fs.stat(filePath);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found");
        return;
      }
      if (!stat.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found");
        return;
      }

      const totalSize = stat.size;
      const contentType = contentTypeForPath(url.pathname);
      const cacheControl = cacheControlForPath(url.pathname);
      const parsed = parseByteRange(req.headers.range ?? null, totalSize);

      if (parsed.kind === "unsatisfiable") {
        res.writeHead(416, {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${totalSize}`,
          "Cache-Control": cacheControl,
        });
        res.end();
        return;
      }

      if (parsed.kind === "valid") {
        const { start, end } = parsed.range;
        const length = end - start + 1;
        res.writeHead(206, {
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${totalSize}`,
          "Content-Length": String(length),
          "Cache-Control": cacheControl,
        });
        if (method === "HEAD") {
          res.end();
          return;
        }
        const fh = await fs.open(filePath, "r");
        try {
          const buf = Buffer.alloc(length);
          await fh.read(buf, 0, length, start);
          res.end(buf);
        } finally {
          await fh.close();
        }
        return;
      }

      res.writeHead(200, {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(totalSize),
        "Cache-Control": cacheControl,
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      const bytes = await fs.readFile(filePath);
      res.end(bytes);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain" });
      }
      res.end("Internal Server Error");
    }
  });
}

export function localContentPlugin(): Plugin {
  const port = Number(process.env.LOCAL_CONTENT_PORT ?? 5399);
  const publishRoot = path.resolve(process.env.LOCAL_PUBLISH_ROOT ?? ".work/publish");
  let contentServer: http.Server | null = null;

  const ensureStarted = (hostServer?: http.Server | null) => {
    if (!hostServer || contentServer) return;
    const server = createLocalContentServer(publishRoot);
    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        // Already running in another local process; leave it intact.
        contentServer = null;
        return;
      }
      console.error("[mangaroom local-content]", err);
    });
    server.listen(port, "127.0.0.1");
    contentServer = server;

    hostServer?.once("close", () => {
      server.close();
      if (contentServer === server) contentServer = null;
    });
  };

  return {
    name: "mangaroom-local-content",
    configureServer(server) {
      ensureStarted(server.httpServer as http.Server | null);
    },
    configurePreviewServer(server) {
      ensureStarted(server.httpServer as http.Server | null);
    },
  };
}
