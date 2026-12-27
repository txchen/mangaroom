import type {
  LibraryResponse,
  ProgressUpdateInput,
  ReadingProgress,
  SeriesDetailResponse,
  SeriesManifest,
} from "../../shared/types.ts";

export class AuthExpiredError extends Error {
  constructor() {
    super("Session expired — please re-authenticate.");
    this.name = "AuthExpiredError";
  }
}

type AuthExpiredListener = () => void;
const authListeners = new Set<AuthExpiredListener>();

export function onAuthExpired(listener: AuthExpiredListener): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function emitAuthExpired(): void {
  for (const listener of authListeners) {
    listener();
  }
}

async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(input, {
    credentials: "same-origin",
    redirect: "manual",
    ...init,
  });

  if (
    response.type === "opaqueredirect" ||
    response.status === 401 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    emitAuthExpired();
    throw new AuthExpiredError();
  }

  return response;
}

export async function fetchLibrary(): Promise<LibraryResponse> {
  const res = await apiFetch("/api/library");
  if (!res.ok) {
    throw new Error(`Failed to load library (${res.status})`);
  }
  return res.json() as Promise<LibraryResponse>;
}

export async function fetchSeriesDetail(slug: string): Promise<SeriesDetailResponse> {
  const res = await apiFetch(`/api/series/${encodeURIComponent(slug)}`);
  if (!res.ok) {
    throw new Error(`Failed to load series (${res.status})`);
  }
  return res.json() as Promise<SeriesDetailResponse>;
}

export async function fetchVolumeProgress(volumeId: string): Promise<ReadingProgress | null> {
  const res = await apiFetch(`/api/volumes/${encodeURIComponent(volumeId)}/progress`);
  if (!res.ok) {
    throw new Error(`Failed to load progress (${res.status})`);
  }
  const data = (await res.json()) as { progress: ReadingProgress | null };
  return data.progress;
}

export async function putVolumeProgress(
  volumeId: string,
  payload: ProgressUpdateInput,
): Promise<{ applied: boolean; stale: boolean; progress: ReadingProgress | null }> {
  const res = await apiFetch(`/api/volumes/${encodeURIComponent(volumeId)}/progress`, {
    method: "PUT",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Failed to save progress (${res.status})`);
  }
  return res.json() as Promise<{
    applied: boolean;
    stale: boolean;
    progress: ReadingProgress | null;
  }>;
}

export async function fetchSeriesManifest(manifestPath: string): Promise<SeriesManifest> {
  const res = await apiFetch(manifestPath, {cache: "no-cache"});
  if (!res.ok) {
    throw new Error(`Failed to load series manifest (${res.status})`);
  }
  const manifest = (await res.json()) as SeriesManifest;
  if (manifest.version !== 1) throw new Error("Unsupported manifest version");
  for (const unit of manifest.units) {
    if (manifest.unitKind !== "mixed") unit.kind ??= manifest.unitKind;
    if (unit.kind !== "volume" && unit.kind !== "chapter") throw new Error("Invalid unit kind");
  }
  manifest.units.sort((a, b) => a.sortOrder - b.sortOrder);
  return manifest;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}
