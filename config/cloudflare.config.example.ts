import { defineMangaRoomConfig } from "mangaroom/config";

export default defineMangaRoomConfig({
  domain: "manga.example.com",
  workerName: "mangaroom",
  d1: { name: "mangaroom", id: "00000000-0000-4000-8000-000000000000" },
  assetsWorker: "mangaroom_assets",
  access: { issuer: "https://example.cloudflareaccess.com", aud: "replace-with-access-audience" },
});
