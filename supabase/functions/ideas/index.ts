// Приймає ідеї із застосунку «Беклог ідей» і швидких команд айфона та записує їх у Notion Content Ideas.
// Секрети Supabase: IDEAS_NOTION_TOKEN (ключ Notion), IDEAS_APP_KEY (ключ застосунку).
const NOTION = "https://api.notion.com/v1";
const VERSION = "2026-03-11";
const SOURCE = Deno.env.get("IDEAS_DATA_SOURCE") ?? "16e43587-b174-81e2-90f9-000b50e0f7c4";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-app-key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const KIND: Record<string, string> = { topic: "Тема", ref: "Оформлення", both: "Тема + оформлення" };
const FMT: Record<string, { type: string; channel: string; format?: string }> = {
  reel: { type: "Reels", channel: "Instagram" },
  car: { type: "Instagram Post", channel: "Instagram", format: "Допис карусель" },
  tg: { type: "Telegram post", channel: "Telegram", format: "ТГ пост" },
  st: { type: "Stories", channel: "Сторіз", format: "Сторізи" },
};
const MAX_IMAGES = 8, MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
class Fail extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

async function sameKey(given: string, wanted: string) {
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([hash(given), hash(wanted)]);
  return a.reduce((d, x, i) => d | (x ^ b[i]), 0) === 0;
}

async function notion(path: string, method: string, body?: unknown) {
  const form = body instanceof FormData;
  const r = await fetch(NOTION + path, {
    method,
    headers: { Authorization: "Bearer " + Deno.env.get("IDEAS_NOTION_TOKEN"), "Notion-Version": VERSION, ...(form ? {} : { "Content-Type": "application/json" }) },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  console.error("notion", path, r.status, data.code, data.message);
  if (r.status === 401) throw new Fail(502, "notion_token", "Ключ Notion не підходить. Перевір IDEAS_NOTION_TOKEN у Supabase.");
  if (r.status === 404) throw new Fail(502, "notion_access", "Notion не дав доступу до Content Ideas. Додай з'єднання до бази.");
  if (r.status === 429) throw new Fail(503, "notion_busy", "Notion зараз перевантажений. Спробуй за хвилину.");
  throw new Fail(502, "notion_error", "Notion не прийняв запис: " + String(data.message ?? r.status).slice(0, 200));
}

const findLinks = (s: string) => [...new Set((s.match(/https?:\/\/[^\s<>"]+/g) ?? []).map((u) => u.replace(/[).,;!]+$/, "")))];
const withoutLinks = (s: string) => s.replace(/https?:\/\/[^\s<>"]+/g, " ").replace(/[ \t]+/g, " ").trim();
const rich = (s: string) => { const out = []; const c = Array.from(s); for (let i = 0; i < c.length; i += 1000) out.push({ type: "text", text: { content: c.slice(i, i + 1000).join("") } }); return out; };
const heading = (s: string) => ({ type: "heading_2", heading_2: { rich_text: rich(s) } });
const paragraphs = (s: string) => s.split(/\n{2,}/).filter((p) => p.trim()).slice(0, 40).map((p) => ({ type: "paragraph", paragraph: { rich_text: rich(p.trim()) } }));

function toBytes(dataUrl: string) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) throw new Fail(400, "bad_image", "Скрін має бути JPEG, PNG, WebP або GIF.");
  const bytes = Uint8Array.from(atob(m[2].replace(/\s/g, "")), (c) => c.charCodeAt(0));
  if (bytes.length > MAX_IMAGE_BYTES) throw new Fail(413, "big_image", "Скрін завеликий, максимум 5 МБ.");
  return { bytes, type: m[1] };
}
async function upload(dataUrl: string, n: number) {
  const { bytes, type } = toBytes(dataUrl), name = `skrin-${n + 1}.${type === "image/jpeg" ? "jpg" : type.slice(6)}`;
  const file = await notion("/file_uploads", "POST", { filename: name, content_type: type });
  const form = new FormData(); form.append("file", new Blob([bytes], { type }), name);
  await notion(`/file_uploads/${file.id}/send`, "POST", form);
  return file.id as string;
}

// deno-lint-ignore no-explicit-any
const titleOf = (p: any) => (p.properties?.["Назва ідеї"]?.title ?? []).map((t: any) => t.plain_text).join("");
const recent = (n: number) => notion(`/data_sources/${SOURCE}/query`, "POST", {
  page_size: n, filter: { property: "Джерело", select: { equals: "Власні ідеї" } }, sorts: [{ timestamp: "created_time", direction: "descending" }],
});

// deno-lint-ignore no-explicit-any
async function save(b: any) {
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const text = str(b.text, 20000), note = str(b.note, 4000), images = Array.isArray(b.images) ? b.images.filter((x: unknown) => typeof x === "string" && x) : [];
  if (!text && !note && !images.length) throw new Fail(400, "empty", "Порожній запис.");
  if (images.length > MAX_IMAGES) throw new Fail(400, "many_images", `Не більше ${MAX_IMAGES} скрінів за раз.`);
  const links = findLinks(text), words = withoutLinks(text), kind = KIND[b.kind] ? b.kind : links.length || images.length ? (words ? "both" : "ref") : "topic";
  let name = words.split("\n").map((x) => x.trim()).find(Boolean) || note.split("\n")[0] || (links[0] ? "з " + new URL(links[0]).hostname.replace(/^www\./, "") : "скрін");
  if (Array.from(name).length > 110) name = Array.from(name).slice(0, 107).join("").trimEnd() + "…";
  if (kind === "ref") name = "[реф] " + name;

  if (Number(b.retry) > 0) { // час першої спроби: чи не записалося воно тоді. Notion округлює час до хвилини
    const since = Number(b.retry) - 60000;
    // deno-lint-ignore no-explicit-any
    const twin = (await recent(50)).results.find((p: any) => titleOf(p) === name && (p.properties?.URL?.url ?? "") === (links[0] ?? "") && Date.parse(p.created_time) >= since);
    if (twin) return { url: twin.url, title: name, existed: true };
  }

  const ids: string[] = [];
  for (const [i, img] of images.entries()) ids.push(await upload(img, i));
  // deno-lint-ignore no-explicit-any
  const props: any = { "Назва ідеї": { title: rich(name) }, "Статус": { status: { name: "Ідея" } }, "Джерело": { select: { name: "Власні ідеї" } } };
  if (links[0]) props.URL = { url: links[0].slice(0, 2000) };
  const f = FMT[b.fmt];
  if (f) { props["Тип контенту"] = { select: { name: f.type } }; props["Канал"] = { multi_select: [{ name: f.channel }] }; if (f.format) props["Формат"] = { multi_select: [{ name: f.format }] }; }
  const children = [
    ...paragraphs("Що це: " + KIND[kind]),
    ...(words ? [heading(kind === "ref" ? "Нотатка" : "Думка"), ...paragraphs(words)] : []),
    ...(note ? [heading("Що подобається в оформленні"), ...paragraphs(note)] : []),
    ...(links.length ? [heading("Посилання"), ...links.slice(0, 20).map((u) => ({ type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ type: "text", text: { content: u.slice(0, 1900), link: { url: u.slice(0, 2000) } } }] } }))] : []),
    ...(ids.length ? [heading("Скріни"), ...ids.map((id) => ({ type: "image", image: { type: "file_upload", file_upload: { id } } }))] : []),
  ].slice(0, 100);
  const page = await notion("/pages", "POST", { parent: { type: "data_source_id", data_source_id: SOURCE }, properties: props, children });
  return { url: page.url, title: name };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    const key = Deno.env.get("IDEAS_APP_KEY") ?? "";
    if (key.length < 16 || !Deno.env.get("IDEAS_NOTION_TOKEN")) throw new Fail(500, "setup", "У Supabase бракує IDEAS_NOTION_TOKEN або IDEAS_APP_KEY (від 16 символів).");
    if (!(await sameKey(req.headers.get("x-app-key") ?? "", key))) throw new Fail(401, "key", "Ключ застосунку не підходить.");
    if (req.method === "GET") {
      const r = await recent(30);
      // deno-lint-ignore no-explicit-any
      return reply(200, { items: r.results.map((p: any) => ({ id: p.id, title: titleOf(p), url: p.url, link: p.properties?.URL?.url ?? "", type: p.properties?.["Тип контенту"]?.select?.name ?? "", at: p.created_time })) });
    }
    if (req.method !== "POST") throw new Fail(405, "method", "Лише GET і POST.");
    const body = await req.json().catch(() => { throw new Fail(400, "json", "Не вдалося прочитати запис."); });
    return reply(200, await save(body ?? {}));
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { error: e.code, message: e.message });
    console.error(e);
    return reply(500, { error: "unknown", message: "Щось пішло не так. Спробуй ще раз." });
  }
});
