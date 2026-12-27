import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SeriesManifest } from "../shared/types.ts";
import { SeriesPageLoader } from "../src/lib/page-loader.ts";
import { readCachedPackBlob, storeCachedPackBlob } from "../src/lib/storage.ts";

vi.mock("../src/lib/storage.ts", () => ({
  readCachedPackBlob: vi.fn(),
  storeCachedPackBlob: vi.fn(),
}));

const file = "pack-1234567890.bin";
function manifest(offset = 3): SeriesManifest {
  return {
    version: 1,
    seriesSlug: "demo",
    title: "Demo",
    author: "",
    description: "",
    unitKind: "volume",
    cover: "cover.webp",
    units: [],
    pageCount: 3,
    totalBytes: offset + 6,
    packs: [{ file, bytes: offset + 6 }],
    pages: [0, offset, offset + 3].map((start, index) => ({
      index,
      pack: file,
      offset: start,
      length: 3,
      width: 100,
      height: 150,
      isSpread: false,
      mime: index === 1 ? "image/avif" : undefined,
      cropBox: { x: 0, y: 0, w: 1, h: 1 },
    })),
  };
}

function controlledResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return { response: new Response(body), controller };
}

describe("SeriesPageLoader", () => {
  let loader: SeriesPageLoader;
  const fetchMock = vi.fn<typeof fetch>();
  const slices: Blob[] = [];
  beforeEach(() => {
    loader = new SeriesPageLoader(manifest());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(readCachedPackBlob).mockResolvedValue(null);
    vi.mocked(storeCachedPackBlob).mockResolvedValue(null);
    vi.spyOn(URL, "createObjectURL").mockImplementation(
      (blob) => `blob:test-${slices.push(blob as Blob)}`,
    );
  });
  afterEach(() => {
    loader.dispose();
    slices.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it("resolves pages progressively on one 200 stream and persists only a complete pack", async () => {
    const { response, controller } = controlledResponse();
    fetchMock.mockResolvedValue(response);
    const first = loader.loadPage(0);
    const second = loader.loadPage(1);
    const encode = (s: string) => new TextEncoder().encode(s);
    controller.enqueue(encode("abcde"));
    await expect(first).resolves.toMatchObject({ source: "network" });
    expect(slices).toHaveLength(1);
    expect(slices[0].type).toBe("image/webp");
    expect(await slices[0].text()).toBe("abc");
    expect(storeCachedPackBlob).not.toHaveBeenCalled();
    controller.enqueue(encode("fghi"));
    await second;
    expect(slices[1].type).toBe("image/avif");
    expect(await slices[1].text()).toBe("def");
    await loader.loadPage(2); // late subscriber, bytes already received, EOF still withheld
    expect(await slices[2].text()).toBe("ghi");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has("Range")).toBe(false);
    expect(storeCachedPackBlob).not.toHaveBeenCalled();
    controller.close();
    await vi.waitFor(() => expect(storeCachedPackBlob).toHaveBeenCalledTimes(1));
    expect(await vi.mocked(storeCachedPackBlob).mock.calls[0][2].text()).toBe("abcdefghi");
  });

  it("races a single mid-pack Range with one full stream, then slices the persisted handle", async () => {
    const offset = 2 * 1024 * 1024 + 1;
    loader = new SeriesPageLoader(manifest(offset));
    const { response, controller } = controlledResponse();
    const bytes = new Uint8Array(offset + 6);
    bytes.set([1, 2, 3, 4, 5, 6], offset);
    const disk = new Blob([bytes]);
    const slice = vi.spyOn(disk, "slice");
    vi.mocked(storeCachedPackBlob).mockResolvedValue(disk);
    fetchMock
      .mockResolvedValueOnce(
        new Response(bytes.slice(offset, offset + 3), {
          status: 206,
          headers: { "Content-Range": `bytes ${offset}-${offset + 2}/${bytes.length}` },
        }),
      )
      .mockResolvedValueOnce(response);
    await Promise.all([loader.loadPage(1), loader.loadPage(1)]);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Range")).toBe(
      `bytes=${offset}-${offset + 2}`,
    );
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).has("Range")).toBe(false);
    expect(slices[0].type).toBe("image/avif");
    expect(Array.from(new Uint8Array(await slices[0].arrayBuffer()))).toEqual([1, 2, 3]);
    expect(storeCachedPackBlob).not.toHaveBeenCalled();
    controller.enqueue(bytes);
    controller.close();
    await vi.waitFor(() => expect(storeCachedPackBlob).toHaveBeenCalledTimes(1));
    await loader.loadPage(2);
    expect(slice).toHaveBeenCalledWith(offset + 3, offset + 6, "image/webp");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves a jump ahead of an active stream without starting another full download", async () => {
    const offset = 3 * 1024 * 1024;
    loader = new SeriesPageLoader(manifest(offset));
    const { response, controller } = controlledResponse();
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(
      new Response("xyz", {
        status: 206,
        headers: { "Content-Range": `bytes ${offset}-${offset + 2}/${offset + 6}` },
      }),
    );
    controller.enqueue(new Uint8Array([1, 2, 3]));
    await loader.loadPage(0);
    await loader.loadPage(1);
    expect(await slices[1].text()).toBe("xyz");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get("Range")).toBe(
      `bytes=${offset}-${offset + 2}`,
    );
    controller.error(new Error("interrupted"));
  });

  it("retains only two pack handles, refreshing recency on a new slice", async () => {
    const data = manifest();
    data.packs = ["a", "b", "c"].map((file) => ({ file, bytes: 9 }));
    data.pages = ["a", "b", "a", "c", "a", "b"].map((pack, index) => ({
      ...data.pages[0],
      pack,
      index,
    }));
    loader = new SeriesPageLoader(data);
    vi.mocked(readCachedPackBlob).mockResolvedValue(new Blob(["abcdefghi"]));
    const sources = [];
    for (const p of data.pages) sources.push((await loader.loadPage(p.index)).source);
    expect(sources).toEqual(["cache", "cache", "ram", "cache", "ram", "cache"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("revokes the oldest 8K URL without predecoding a second copy", async () => {
    const data = manifest();
    data.pages = Array.from({ length: 9 }, (_, index) => ({
      ...data.pages[0],
      index,
      width: 2808,
      height: 4320,
    }));
    const evict = vi.fn();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const decode = vi.fn();
    vi.stubGlobal(
      "Image",
      class {
        decode = decode;
      },
    );
    vi.mocked(readCachedPackBlob).mockResolvedValue(new Blob(["abcdefghi"]));
    loader = new SeriesPageLoader(data, false, evict);
    for (const page of data.pages) await loader.loadPage(page.index);
    expect(decode).not.toHaveBeenCalled();
    expect(evict.mock.calls).toEqual([[0]]);
    expect(revoke).toHaveBeenCalledWith("blob:test-1");
  });

  it("aborts an obsolete next-pack stream and permits a fresh request", async () => {
    const data = manifest();
    data.packs = ["a", "b", "c"].map((file) => ({ file, bytes: 3 }));
    data.pages = data.packs.map(({ file }, index) => ({ ...data.pages[0], index, pack: file }));
    loader = new SeriesPageLoader(data);
    fetchMock
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((_, reject) => {
            init!.signal!.onabort = () => reject(new Error("cancelled"));
          }),
      )
      .mockResolvedValueOnce(new Response("abc"));
    loader.prefetchAround([0]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    loader.setWindow([2], true);
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true);
    await expect(loader.loadPage(1)).resolves.toMatchObject({ index: 1 });
  });

  it("never persists a truncated stream and retries on the next request", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("abc"))
      .mockResolvedValueOnce(new Response("abcdefghi"));
    await expect(loader.loadPage(1)).rejects.toThrow(/Incomplete pack/);
    expect(storeCachedPackBlob).not.toHaveBeenCalled();
    await expect(loader.loadPage(1)).resolves.toMatchObject({ source: "network" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to blob() when getReader is unavailable", async () => {
    const response = new Response("abcdefghi");
    Object.defineProperty(response, "body", { value: null });
    vi.spyOn(response, "blob").mockResolvedValue(new Blob(["abcdefghi"]));
    fetchMock.mockResolvedValue(response);
    await loader.loadPage(1);
    expect(await slices[0].text()).toBe("def");
    expect(storeCachedPackBlob).toHaveBeenCalledOnce();
  });

  it("reads an offline mid-pack page without fetching", async () => {
    const offset = 3 * 1024 * 1024;
    loader = new SeriesPageLoader(manifest(offset), true);
    vi.mocked(readCachedPackBlob).mockResolvedValue(new Blob([new Uint8Array(offset), "abcdef"]));
    await expect(loader.loadPage(1)).resolves.toMatchObject({ source: "cache" });
    expect(await slices[0].text()).toBe("abc");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
