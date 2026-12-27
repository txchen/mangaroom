export interface ByteRange {
  start: number;
  end: number;
}

export type ParsedRangeResult =
  | { kind: "none" }
  | { kind: "valid"; range: ByteRange }
  | { kind: "unsatisfiable" };

/**
 * Parses a single HTTP Range header (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
 */
export function parseByteRange(rangeHeader: string | null, totalSize: number): ParsedRangeResult {
  if (!rangeHeader) return { kind: "none" };
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { kind: "unsatisfiable" };
  }

  const spec = trimmed.slice(6).trim();
  // Multi-range requests are rejected cleanly rather than partially honored.
  if (!spec || spec.includes(",")) {
    return { kind: "unsatisfiable" };
  }

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match || totalSize <= 0) {
    return { kind: "unsatisfiable" };
  }

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) {
    return { kind: "unsatisfiable" };
  }

  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: "unsatisfiable" };
    }
    const start = Math.max(0, totalSize - suffix);
    return { kind: "valid", range: { start, end: totalSize - 1 } };
  }

  const start = Number(startStr);
  const end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { kind: "unsatisfiable" };
  }

  return { kind: "valid", range: { start, end } };
}

export function contentTypeForPath(pathname: string): string {
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".bin")) return "application/octet-stream";
  return "application/octet-stream";
}

export function cacheControlForPath(pathname: string): string {
  if (/\/pack-[0-9a-f]{6,}\.bin$/i.test(pathname)) {
    return "public, max-age=31536000, immutable";
  }
  if (pathname.endsWith("cover.webp") || /\/covers\/[^/]+\.webp$/i.test(pathname)) {
    return "public, max-age=3600";
  }
  return "public, max-age=300";
}

export function serveBytesWithRange(
  bytes: Uint8Array,
  request: Request,
  contentType: string,
  cacheControl: string,
): Response {
  const totalSize = bytes.byteLength;
  const isHead = request.method === "HEAD";
  const parsed = parseByteRange(request.headers.get("Range"), totalSize);

  const baseHeaders: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
  };

  if (parsed.kind === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes */${totalSize}`,
      },
    });
  }

  if (parsed.kind === "valid") {
    const { start, end } = parsed.range;
    const slice = bytes.subarray(start, end + 1);
    return new Response(isHead ? null : slice, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${totalSize}`,
        "Content-Length": String(slice.byteLength),
      },
    });
  }

  return new Response(isHead ? null : bytes, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Type": contentType,
      "Content-Length": String(totalSize),
    },
  });
}

/**
 * Streams only the inclusive byte slice [start, end] from an upstream body stream
 * and cancels the upstream reader immediately once `end` is reached.
 */
export function sliceStreamToRange(
  body: ReadableStream<Uint8Array>,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let offset = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (!value || value.byteLength === 0) continue;

        const chunkStart = offset;
        const chunkEnd = offset + value.byteLength - 1;
        offset += value.byteLength;

        if (chunkEnd < start) {
          continue;
        }

        const sliceStart = Math.max(0, start - chunkStart);
        const sliceEnd = Math.min(value.byteLength, end - chunkStart + 1);
        if (sliceEnd > sliceStart) {
          controller.enqueue(value.subarray(sliceStart, sliceEnd));
        }

        if (chunkEnd >= end) {
          await reader.cancel().catch(() => {});
          controller.close();
          return;
        }
        return;
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
    },
  });
}
