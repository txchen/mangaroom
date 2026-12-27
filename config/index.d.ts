import type { CloudflareConfig } from "cf/config";

export interface MangaRoomOptions {
  domain: string;
  workerName?: string;
  d1: { name: string; id: string };
  assetsWorker: string;
  access: { issuer: string; aud: string };
  serviceTokenEmail?: string;
}

export declare function defineMangaRoomConfig(options: MangaRoomOptions): CloudflareConfig;
