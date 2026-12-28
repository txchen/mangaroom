import { checkSlug, libraryFile, readJson, saveJson, version } from "./instance.mjs";

const roles = ["作者", "作画", "原作"];
function field(box, key) {
  return (box ?? [])
    .filter((item) => item.key === key)
    .flatMap((item) => [item.value].flat())
    .map((v) => (typeof v === "string" ? v : v?.v))
    .map((v) => v?.trim())
    .filter(Boolean);
}

export function parseSubject(subject, aliases = new Map()) {
  const names = roles.flatMap((role) => field(subject.infobox, role));
  const authors = [...new Set(names.map((name) => aliases.get(name) ?? name))];
  const title = subject.name_cn?.trim() || subject.name?.trim();
  if (!title || !Number.isSafeInteger(subject.id) || subject.type !== 1)
    throw new Error("Expected a Bangumi book subject");
  const skip = new Set([
    ...names,
    ...authors,
    title,
    subject.name,
    "漫画",
    "日本漫画",
    "日本",
    "单行本",
  ]);
  const tags = (subject.tags ?? [])
    .map((tag) => tag.name?.trim())
    .filter((t) => t && !skip.has(t) && !/^\d{4}年?$/.test(t) && !/[!?#/]/.test(t));
  return {
    title,
    originalTitle: subject.name.trim(),
    author: authors.join(" / "),
    summary: subject.summary?.trim() ?? "",
    tags: [...new Set(tags)].slice(0, 6),
    bangumiId: subject.id,
  };
}

async function request(endpoint, body) {
  const response = await fetch("https://api.bgm.tv/v0/" + endpoint, {
    method: body ? "POST" : "GET",
    headers: { "User-Agent": `mangaroom/${version}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Bangumi " + endpoint + ": HTTP " + response.status);
  return response.json();
}

export async function lookup({ id, query, dryRun }) {
  if (id == null) {
    const { data } = await request("search/subjects", { keyword: query, filter: { type: [1] } });
    if (!data?.length) throw new Error("No Bangumi matches for " + query);
    const books = data.filter((s) => s.platform === "漫画");
    const best = books.find((s) => [s.name, s.name_cn].includes(query)) ?? books[0] ?? data[0];
    if (dryRun)
      for (const s of data.slice(0, 5))
        console.log(s === best ? "*" : " ", s.id, s.name_cn || s.name, s.name, s.platform);
    id = best.id;
  }
  if (!/^[1-9]\d*$/.test(id)) throw new Error("Invalid Bangumi subject ID");
  const subject = await request("subjects/" + id);
  // Subject infoboxes often use Japanese names. Bangumi's person records
  // have explicit Simplified Chinese aliases; don't guess from popular tags.
  const aliases = new Map();
  if (roles.some((role) => field(subject.infobox, role).length)) {
    try {
      const people = await request("subjects/" + id + "/persons");
      for (const person of people.filter((p) => roles.includes(p.relation)).slice(0, 6)) {
        const { infobox } = await request("persons/" + person.id);
        const [alias] = field(infobox, "简体中文名");
        if (alias) aliases.set(person.name, alias);
      }
    } catch (error) {
      console.warn("Using original author names:", error.message);
    }
  }
  const metadata = parseSubject(subject, aliases);
  if (dryRun) console.log(JSON.stringify(metadata, null, 2));
  return metadata;
}

export function mergeMetadata(current, metadata, overwrite = false) {
  const merged = { ...current };
  for (const [key, value] of Object.entries(metadata)) {
    if ((overwrite || !current[key] || current[key].length === 0) && value && value.length !== 0)
      merged[key] = value;
  }
  return merged;
}

export async function fetchMetadata(slug, flags) {
  const file = libraryFile(checkSlug(slug));
  const current = await readJson(file);
  const data = await lookup({
    id: flags.id,
    query: flags.query || current.originalTitle || current.title || slug,
    dryRun: flags["dry-run"],
  });
  if (flags["dry-run"]) return;
  await saveJson(file, mergeMetadata(current, data, flags.overwrite));
  console.log("Updated", file);
}
