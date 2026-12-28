import type {
  LibraryResponse,
  ProgressUpdateInput,
  ProgressState,
  SeriesDetailResponse,
  SeriesManifest,
} from "../../shared/types.ts";

export class AuthExpiredError extends Error {
  constructor() {
    super("Session expired — please re-authenticate.");
    this.name = "AuthExpiredError";
  }
}

export class NetworkError extends Error {}

const readerKey = "mangaroom:reader";
let reader = typeof window === "undefined" ? null : localStorage.getItem(readerKey);
let verified = false;
let expired = false;

export function readerEmail() {
  return reader;
}

export function verifiedReader() {
  return verified && reader && localStorage.getItem(readerKey) === reader ? reader : null;
}

export function acceptReader(email: string) {
  if (expired || !email) throw new AuthExpiredError();
  if (reader !== localStorage.getItem(readerKey)) {
    location.reload();
    throw new AuthExpiredError();
  }
  localStorage.setItem(readerKey, email);
  if (reader && reader !== email) {
    verified = false;
    location.reload();
    throw new AuthExpiredError();
  }
  reader = email;
  verified = true;
}

export function watchReader() {
  const check = () => {
    if (localStorage.getItem(readerKey) !== reader) location.reload();
  };
  window.addEventListener("storage", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("offline", () => {
    verified = false;
  });
}

function readerHeaders() {
  const email = verifiedReader();
  if (!email) throw new AuthExpiredError();
  return { "X-MangaRoom-Reader": encodeURIComponent(email), "Content-Type": "application/json" };
}

type AuthExpiredListener = () => void;
const authListeners = new Set<AuthExpiredListener>();

export function onAuthExpired(listener: AuthExpiredListener): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function emitAuthExpired(): void {
  expired = true;
  verified = false;
  if (reader === localStorage.getItem(readerKey)) localStorage.removeItem(readerKey);
  reader = null;
  for (const listener of authListeners) {
    listener();
  }
}

async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(input, {
    credentials: "same-origin",
    redirect: "manual",
    ...init,
  }).catch(() => {
    throw new NetworkError("Network unavailable");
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

export async function fetchReader(): Promise<string> {
  const res = await apiFetch("/api/me");
  if (!res.ok) throw new Error("Failed to identify reader");
  return (await res.json()).email;
}

export async function fetchVolumeProgress(volumeId: string): Promise<ProgressState> {
  const res = await apiFetch(`/api/volumes/${encodeURIComponent(volumeId)}/progress`, {
    headers: readerHeaders(),
  });
  if (!res.ok) throw new Error(`Failed to load progress (${res.status})`);
  return res.json();
}

export async function putVolumeProgress(
  volumeId: string,
  payload: ProgressUpdateInput,
): Promise<(ProgressState & { applied: boolean; stale: boolean }) | null> {
  const res = await apiFetch(`/api/volumes/${encodeURIComponent(volumeId)}/progress`, {
    method: "PUT",
    keepalive: true,
    headers: readerHeaders(),
    body: JSON.stringify(payload),
  });
  if (res.status === 404 && (await res.json()).error === "Volume not found") return null;
  if (!res.ok) throw new Error(`Failed to save progress (${res.status})`);
  return res.json();
}

async function mutate<T>(
  path: string,
  method: "PUT" | "POST" | "DELETE",
  body?: object,
): Promise<T> {
  const res = await apiFetch(path, {
    method,
    headers: readerHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Failed to update library (${res.status})`);
  return res.json();
}

export function setFavorite(slug: string, favorite: boolean) {
  return mutate<{ favorite: boolean }>(`/api/series/${encodeURIComponent(slug)}/favorite`, "PUT", {
    favorite,
  });
}

export function updateSeriesProgress(
  slug: string,
  action: "mark-read" | "clear",
  volumeId?: string,
) {
  return mutate<{ changes: ProgressState[] }>(
    `/api/series/${encodeURIComponent(slug)}/progress`,
    "POST",
    { action, volumeId },
  );
}

export async function fetchSeriesManifest(manifestPath: string): Promise<SeriesManifest> {
  const res = await apiFetch(manifestPath, { cache: "no-cache" });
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
