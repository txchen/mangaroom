import { runInNewContext } from "node:vm";
import { it, expect, vi } from "vite-plus/test";
import { buildServiceWorkerSource } from "../vite-plugins/sw-plugin.ts";

function worker(failure?: string) {
  const html = '<div id="app"></div><script src="/main.js"></script><link href="/main.css">';
  const types: Record<string, string> = {
    "/": "text/html",
    "/main.js": "text/javascript",
    "/main.css": "text/css",
  };
  const cache = new Map<string, Response>();
  const skipWaiting = vi.fn();
  const handlers: Record<string, (event: object) => void> = {};
  const self = {
    skipWaiting,
    location: new URL("https://example.test"),
    addEventListener: (key: string, fn: (typeof handlers)[string]) => {
      handlers[key] = fn;
    },
  };
  runInNewContext(buildServiceWorkerSource("new", ["/main.js", "/main.css", "/icon.png"], false), {
    self,
    URL,
    caches: { open: async () => ({ put: (k: string, v: Response) => cache.set(k, v) }) },
    fetch: async (path: string) =>
      new Response(html, {
        status: path === "/icon.png" || (path === failure && path !== "/") ? 503 : 200,
        headers: { "content-type": path === failure ? "image/png" : (types[path] ?? "image/png") },
      }),
  });
  const install = () => new Promise<void>((resolve) => handlers.install({ waitUntil: resolve }));
  const navigate = () =>
    new Promise<Response>((resolve) =>
      handlers.fetch({
        request: {
          url: "https://example.test/icon.png",
          mode: "navigate",
          headers: new Headers(),
          method: "GET",
        },
        respondWith: resolve,
      }),
    );
  return { cache, skipWaiting, install, navigate };
}

it("rejects a non-HTML shell or missing critical entry before activation", async () => {
  for (const path of ["/", "/main.js", "/main.css"]) {
    const sw = worker(path);
    await expect(sw.install()).rejects.toThrow();
    expect(sw.skipWaiting).not.toHaveBeenCalled();
  }
});
it("tolerates missing icons and never replaces the shell on image navigation", async () => {
  const sw = worker();
  await sw.install();
  expect(sw.skipWaiting).toHaveBeenCalled();
  expect((await sw.navigate()).headers.get("content-type")).toBe("image/png");
  expect(sw.cache.get("/index.html")?.headers.get("content-type")).toBe("text/html");
});
