#!/usr/bin/env node
// Daily Japanese item-effect data for items-ja/index.html.
//
//   node scripts/items-ja.mjs
//   LOCAL_DIR=/path/to/dumps node scripts/items-ja.mjs   # offline test
//
// Sources
//   - Deadlock API item assets (Japanese + English): names, effect text and
//     stat labels exactly as the game's own Japanese localization has them.
//   - The game's English localization files, mirrored on GitHub by
//     SteamTracking/GameTracking-Deadlock: fills in names, effect text and
//     labels the API does not have yet (event items in particular).
//
// Writes
//   data/items-ja/items.json     every item currently in the shop (+ events)
//   data/items-ja/history.json   changes found by the daily check, last 30 days
//   items/icons/<id>.webp        item icons (shared with the item usage page)
//
// Nothing is written when a source fails or looks broken, so the site keeps
// the previous day's data.

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const API = "https://api.deadlock-api.com";
const TRACKING = "SteamTracking/GameTracking-Deadlock";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "data/items-ja");
const LOCAL = process.env.LOCAL_DIR;
const KEEP_DAYS = 30;
const UA = { "user-agent": "deadlock-lab item translations (+https://github.com/pmansd/deadlock-lab)" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => access(p).then(() => true, () => false);
async function fetchRetry(url, as = "json", headers = {}) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url, { headers: { ...UA, ...headers } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      if (as === "json") return await res.json();
      if (as === "text") return await res.text();
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      await sleep(3000 * (i + 1));
    }
  }
  throw last;
}

// ---------------------------------------------------------------- sources

async function loadApi(lang) {
  if (LOCAL) return JSON.parse(await readFile(join(LOCAL, lang === "japanese" ? "ja.json" : "en.json"), "utf8"));
  return fetchRetry(`${API}/v1/assets/items/by-type/upgrade?language=${lang}`);
}

async function loadVersion() {
  if (LOCAL) return JSON.parse(await readFile(join(LOCAL, "cv.json"), "utf8")).reduce((a, b) => Math.max(a, b), 0);
  const list = await fetchRetry(`${API}/v1/assets/client-versions`);
  return list.reduce((a, b) => Math.max(a, b), 0);
}

// Valve KeyValues localization file -> { lowercased key: value }
function parseLoc(text, into) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*"([^"]+)"\s+"((?:[^"\\]|\\.)*)"/);
    if (m) into[m[1].toLowerCase()] = m[2].replace(/\\"/g, '"').replace(/\\n/g, "\n");
  }
  return into;
}

async function loadGameEnglish() {
  const loc = {};
  if (LOCAL) {
    for (const f of ["citadel_attributes_english.txt", "citadel_mods_english.txt", "citadel_christmas_items_english.txt", "citadel_seasonal_english.txt"]) {
      if (await exists(join(LOCAL, f))) parseLoc(await readFile(join(LOCAL, f), "utf8"), loc);
    }
    return loc;
  }
  const auth = process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const tree = await fetchRetry(`https://api.github.com/repos/${TRACKING}/git/trees/HEAD?recursive=1`, "json", auth);
  // Attributes and item text, including any seasonal/event file (e.g. citadel_christmas_items).
  const files = tree.tree.map((t) => t.path).filter((p) =>
    /^game\/citadel\/resource\/localization\/[^/]+\/citadel_[a-z_]+_english\.txt$/.test(p) &&
    /(attributes|mods|items|seasonal)_english/.test(p));
  for (const f of files) parseLoc(await fetchRetry(`https://raw.githubusercontent.com/${TRACKING}/HEAD/${f}`, "text"), loc);
  console.log(`Game localization files: ${files.length}`);
  return loc;
}

// Japanese game localization files copied from a game install into the repo
// (the API and the GitHub mirror do not carry them for event items).
async function loadGameJapanese() {
  const { readdir } = await import("node:fs/promises");
  const dir = join(OUT, "game-loc");
  const loc = {};
  if (!(await exists(dir))) return loc;
  for (const f of await readdir(dir)) if (/_japanese\.txt$/.test(f)) parseLoc(await readFile(join(dir, f), "utf8"), loc);
  console.log(`Japanese game files: ${Object.keys(loc).length} strings`);
  return loc;
}

// ---------------------------------------------------------------- text

const SVG_TAGS = new Set(["svg", "path", "g", "defs", "clippath", "rect", "circle", "ellipse", "polygon", "polyline", "line", "lineargradient", "radialgradient", "stop", "mask", "use"]);
const OK_TAGS = new Set(["span", "br", "b", "i", "em", "strong", "img", ...SVG_TAGS]);
const OK_ATTR = /^(class|style|src|alt|width|height|viewbox|fill|fill-rule|clip-rule|clip-path|d|xmlns|transform|id|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|points|stroke|stroke-width|stroke-linecap|stroke-linejoin|opacity|fill-opacity|offset|stop-color|gradientunits|gradienttransform)$/i;

// Keep the game's inline markup (highlight spans, inline stat icons), drop anything else.
function sanitize(html) {
  return html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, (all, tag, attrs) => {
    const t = tag.toLowerCase();
    if (!OK_TAGS.has(t)) return "";
    if (all.startsWith("</")) return `</${tag}>`;
    const kept = [];
    for (const m of attrs.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("[^"]*"|'[^']*')/g)) {
      const name = m[1], val = m[2].slice(1, -1);
      if (!OK_ATTR.test(name) || /javascript:|expression\(|url\(\s*['"]?\s*(?!#)/i.test(val)) continue;
      if (name.toLowerCase() === "src" && !/^https:\/\//.test(val)) continue;
      kept.push(`${name}="${val.replace(/"/g, "&quot;")}"`);
    }
    const self = /\/\s*$/.test(attrs) || t === "br" || t === "img";
    return `<${tag}${kept.length ? " " + kept.join(" ") : ""}${self && t !== "br" ? "/" : ""}>`;
  });
}

// Inline SVG icons repeat hundreds of times; store each once.
const svgs = {};
function dedupeSvg(html) {
  return html.replace(/<svg[\s\S]*?<\/svg>/gi, (svg) => {
    const n = createHash("sha1").update(svg).digest("hex").slice(0, 8);
    svgs[n] = svg;
    return `<i class="ico" data-s="${n}"></i>`;
  });
}

const cleanText = (html) => (html ? dedupeSvg(sanitize(html)).trim() : null);

function plain(html) {
  if (!html) return "";
  return html
    .replace(/<i class="ico"[^>]*><\/i>/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
}

const sig = (s) => createHash("sha1").update(s || "").digest("hex").slice(0, 10);
const isInternal = (s) => !s || /^[a-z0-9_]+$/.test(s);

// ---------------------------------------------------------------- build

const fmtNum = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(Math.round(n * 100) / 100);
};

// Claude's translations for text the game has no Japanese for.
//   data/items-ja/claude-ja.json   { texts: { <key>: { en, ja } }, labels: { <English label>: <Japanese> } }
// Anything still missing is listed in data/items-ja/untranslated.json for the
// daily translation task.
const missing = { texts: {}, labels: {} };
const textKey = (html) => sig(html);

function buildItems(ja, en, game, gameJa = {}, mt = { texts: {}, labels: {} }) {
  const EN = new Map(en.map((i) => [i.id, i]));
  const byClass = new Map(en.map((i) => [i.class_name, i.id]));
  const items = [];
  // Official English -> Japanese stat labels seen anywhere in the game data.
  const JAI = new Map(ja.map((i) => [i.id, i]));
  const gloss = {};
  for (const ei of en) for (const [k, p] of Object.entries(ei.properties || {})) {
    const q = JAI.get(ei.id)?.properties?.[k];
    if (p?.label && q?.label && q.label !== p.label && /[ぁ-んァ-ヶ一-龠]/.test(q.label)) gloss[p.label] ??= q.label;
  }

  for (const j of ja) {
    const e = EN.get(j.id);
    if (!e || !j.shopable || j.disabled) continue;
    if (/disabled/i.test(e.name)) continue;
    const cls = j.class_name;
    const img = e.shop_image_webp || e.image_webp || e.shop_image || e.image || "";
    const event = /\/seasonal\//.test(img);

    const gname = game[cls.toLowerCase()];
    const nameEn = !isInternal(e.name) ? e.name : gname || cls;
    const gj = gameJa[cls.toLowerCase()];
    const nameJa = !isInternal(j.name) && j.name !== e.name ? j.name : gj && gj !== nameEn ? gj : null;
    let hasEn = false, hasMt = false;
    const pickText = (textJa, src) => {
      if (textJa) return { text: cleanText(textJa) };
      if (!src) return { text: null };
      const html = cleanText(src), key = textKey(html);
      const t = mt.texts[key];
      if (t?.ja) { hasMt = true; return { text: t.ja, mt: true }; }
      hasEn = true;
      (missing.texts[key] ||= { en: html, items: [] }).items.push(nameEn);
      return { text: html };
    };

    // Stat labels: Japanese from the API, otherwise English (API, then game files).
    const label = (key) => {
      const pj = j.properties?.[key] || {}, pe = e.properties?.[key] || {};
      const k = key.toLowerCase();
      const gjl = gameJa[`${k}_label`];
      const jl = pj.label && pj.label !== pe.label ? pj.label : gjl && gjl !== (pe.label || game[`${k}_label`]) ? gjl : null;
      const en = pe.label || game[`${k}_label`] || null;
      const gl = !jl && en ? gloss[en] : null;
      const ml = !jl && !gl && en ? mt.labels[en] : null;
      return {
        label: jl || gl || ml || en,
        mt: !!ml,
        labelEn: en,
        postfix: pj.postfix ?? gameJa[`${k}_postfix`] ?? pe.postfix ?? game[`${k}_postfix`] ?? "",
        prefix: pj.prefix ?? pe.prefix ?? game[`${k}_prefix`] ?? "",
        ja: !!(jl || gl),
      };
    };

    const inlineName = (k, lang = "en") => {
      const l = k.toLowerCase();
      if (lang === "ja") {
        const v = gameJa[`inlineattribute_${l}`] || label(k).ja && label(k).label || gameJa[`${l}_label`] || gameJa[`bonus${l}_label`] || gameJa[`statdesc_${l}`];
        if (v) return v;
      }
      return game[`inlineattribute_${l}`] || e.properties?.[k]?.label || game[`${l}_label`] || game[`bonus${l}_label`] ||
        game[`statdesc_${l}`] || k.replace(/([a-z])([A-Z])/g, "$1 $2");
    };

    // English event text from the game files uses tokens the API normally resolves.
    const resolveTokens = (s, lang = "en") => s
      .replace(/\{g:citadel_inline_attribute:'([^']+)'\}/g, (_, k) => `<span class="highlight">${inlineName(k, lang)}</span>`)
      .replace(/\{s:sign\}/g, "")
      .replace(/\{s:([A-Za-z0-9_]+)\}/g, (_, k) => {
        const p = e.properties?.[k];
        return p && p.value != null ? fmtNum(String(p.value).replace(/[^\d.\-]+$/, "")) : "";
      });

    const stat = (key, kind) => {
      const pj = j.properties?.[key] || e.properties?.[key];
      if (!pj || pj.value == null) return null;
      const n = parseFloat(pj.value);
      if (n === 0 && key.startsWith("Ability")) return null;
      const L = label(key);
      if (!L.label) return null; // the game does not show unlabelled values either
      if (L.mt) hasMt = true;
      else if (!L.ja && !/[ぁ-んァ-ヶ一-龠]/.test(L.label)) { hasEn = true; (missing.labels[L.label] ||= { items: [] }).items.push(nameEn); }
      let raw = String(pj.value).trim();
      const pf = (L.postfix || "").trim();
      if (pf && raw.endsWith(pf)) raw = raw.slice(0, -pf.length).trim();
      let v = fmtNum(raw);
      if (/\{s:sign\}/.test(L.prefix || "") && n > 0) v = "+" + v;
      let post = L.postfix || "";
      if (post.trim() === "s" && /[ぁ-んァ-ヶ一-龠]/.test(L.label || "")) post = "秒";
      const sf = (j.properties?.[key] || e.properties?.[key])?.scale_function || {};
      let scale = null;
      if (sf.stat_scale) {
        const s = fmtNum(sf.stat_scale);
        if (sf.specific_stat_scale_type === "ETechPower") scale = { type: "spirit", x: s };
        else if (sf.specific_stat_scale_type === "ELevelUpBoons") scale = { type: "boon", x: s };
      }
      return { k: key, label: L.label, value: v + post, kind, neg: n < 0 || !!pj.negative_attribute, ...(scale ? { scale } : {}), ...(L.mt ? { mt: true } : {}) };
    };

    // Descriptions the tooltip sections did not carry (older layout / event items).
    const descJ = j.description || {}, descE = e.description || {};
    const gameDesc = game[`${cls.toLowerCase()}_desc`];
    const gameDescJa = gameJa[`${cls.toLowerCase()}_desc`];
    let descPool = [];
    const pickDesc = (type) => {
      const keys = type === "active" ? ["active", "desc", "desc2"] : ["passive", "desc", "desc2"];
      for (const k of keys) {
        if (descJ[k] && !descPool.includes(k)) { descPool.push(k); return { ja: descJ[k], en: descE[k] || descJ[k] }; }
      }
      if ((gameDesc || gameDescJa) && !descPool.includes("game")) {
        descPool.push("game");
        const en = gameDesc ? resolveTokens(gameDesc) : null;
        const jaT = gameDescJa && gameDescJa !== gameDesc ? resolveTokens(gameDescJa, "ja") : null;
        return { ja: jaT, en: en || jaT };
      }
      return null;
    };

    const sections = [];
    const secsJ = j.tooltip_sections || [], secsE = e.tooltip_sections || [];
    secsJ.forEach((s, si) => {
      const type = s.section_type || "passive";
      const blocks = [];
      (s.section_attributes || []).forEach((a, ai) => {
        const ae = secsE[si]?.section_attributes?.[ai] || {};
        let tj = a.loc_string || null, te = ae.loc_string || null;
        if (!tj && !te && type !== "innate" && ai === 0) {
          const d = pickDesc(type);
          if (d) { tj = d.ja; te = d.en; }
        }
        const textJa = tj && te && tj !== te ? tj : null;
        const T = pickText(textJa, te || tj);
        const stats = [
          ...(a.important_properties || []).map((k) => stat(k, "imp")),
          ...(a.elevated_properties || []).map((k) => stat(k, "elev")),
          ...(a.properties || []).map((k) => stat(k, "std")),
        ].filter(Boolean);
        if (!T.text && !stats.length) return;
        blocks.push({ text: T.text, ...(T.mt ? { mt: true } : {}), en: sig(plain(sanitize(te || ""))), stats });
      });
      if (blocks.length) sections.push({ type, blocks });
    });
    // Effect text with no tooltip section to put it in.
    if (!descPool.length && !sections.some((s) => s.blocks.some((b) => b.text))) {
      const d = pickDesc(j.activation && j.activation !== "passive" ? "active" : "passive");
      if (d) {
        const textJa = d.ja && d.ja !== d.en ? d.ja : null;
        const T = pickText(textJa, d.en);
        sections.push({ type: j.activation && j.activation !== "passive" ? "active" : "passive", blocks: [{ text: T.text, ...(T.mt ? { mt: true } : {}), en: sig(plain(sanitize(d.en || ""))), stats: [] }] });
      }
    }

    items.push({
      id: j.id,
      cls,
      name: nameJa || nameEn,
      name_en: nameEn,
      ja: !hasEn && !hasMt,   // fully the game's own Japanese
      tr: hasEn ? "en" : hasMt ? "mt" : null, // en: some English left, mt: Claude translated
      event,
      slot: j.item_slot_type,
      tier: j.item_tier,
      cost: j.cost ?? e.cost ?? null,
      active: !!j.is_active_item,
      sections,
      components: (e.component_items || []).map((c) => byClass.get(c)).filter(Boolean),
      icon_url: img,
    });
  }
  items.sort((a, b) => a.tier - b.tier || a.name_en.localeCompare(b.name_en));
  return items;
}

// ---------------------------------------------------------------- history

function flat(item) {
  const texts = {}, stats = {}, seen = {};
  for (const s of item.sections) {
    const n = (seen[s.type] = (seen[s.type] ?? -1) + 1);
    s.blocks.forEach((b, bi) => {
      if (b.text) texts[`${s.type}:${n}:${bi}`] = { t: plain(b.text), en: b.en, type: s.type };
      for (const st of b.stats) stats[st.k] = { label: st.label, value: st.value, type: s.type };
    });
  }
  return { texts, stats };
}

const SLOT = { weapon: "武器", vitality: "バイタリティ", spirit: "スピリット" };
const SEC = { innate: "基本効果", passive: "パッシブ", active: "アクティブ" };

function diffItems(prev, cur) {
  const P = new Map(prev.map((i) => [i.id, i])), C = new Map(cur.map((i) => [i.id, i]));
  const out = [];
  const head = (i) => ({ id: i.id, cls: i.cls, name: i.name, name_en: i.name_en, slot: i.slot, tier: i.tier, event: i.event });

  for (const c of cur) {
    const p = P.get(c.id);
    if (!p) { out.push({ ...head(c), kinds: ["追加"], changes: [{ kind: "追加", field: "アイテム", before: "", after: c.name }] }); continue; }
    const ch = [];
    if (p.name_en !== c.name_en) ch.push({ kind: "名称・訳の変更", field: "アイテム名（英語）", before: p.name_en, after: c.name_en });
    if (p.name !== c.name && p.name_en === c.name_en) ch.push({ kind: "名称・訳の変更", field: "アイテム名", before: p.name, after: c.name });
    if (p.cost !== c.cost) ch.push({ kind: "価格・ティア変更", field: "価格", before: `${p.cost}`, after: `${c.cost}` });
    if (p.tier !== c.tier) ch.push({ kind: "価格・ティア変更", field: "ティア", before: `T${p.tier}`, after: `T${c.tier}` });
    if (p.slot !== c.slot) ch.push({ kind: "価格・ティア変更", field: "カテゴリ", before: SLOT[p.slot] || p.slot, after: SLOT[c.slot] || c.slot });

    const fp = flat(p), fc = flat(c);
    for (const k of new Set([...Object.keys(fp.texts), ...Object.keys(fc.texts)])) {
      const a = fp.texts[k], b = fc.texts[k];
      if ((a?.t || "") === (b?.t || "")) continue;
      const translationOnly = a && b && a.en === b.en;
      ch.push({ kind: translationOnly ? "名称・訳の変更" : "効果変更", field: `効果文（${SEC[(a || b).type] || "効果"}）`, before: a?.t || "", after: b?.t || "", text: true });
    }
    for (const k of new Set([...Object.keys(fp.stats), ...Object.keys(fc.stats)])) {
      const a = fp.stats[k], b = fc.stats[k];
      if (a && b && a.value === b.value && a.label === b.label) continue;
      if (a && b && a.value === b.value) { ch.push({ kind: "名称・訳の変更", field: "数値の項目名", before: a.label, after: b.label }); continue; }
      ch.push({ kind: "数値変更", field: (b || a).label, before: a ? a.value : "なし", after: b ? b.value : "なし" });
    }
    if (ch.length) out.push({ ...head(c), kinds: [...new Set(ch.map((x) => x.kind))], changes: ch });
  }
  for (const p of prev) if (!C.has(p.id)) out.push({ ...head(p), kinds: ["削除"], changes: [{ kind: "削除", field: "アイテム", before: p.name, after: "" }] });
  return out;
}

// ---------------------------------------------------------------- main

function jstDate(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
}

async function main() {
  const [ja, en, version, game, gameJa] = await Promise.all([loadApi("japanese"), loadApi("english"), loadVersion(), loadGameEnglish(), loadGameJapanese()]);
  if (!Array.isArray(ja) || !Array.isArray(en) || ja.length < 100 || en.length < 100) throw new Error("Item data looks incomplete");

  const mtPath = join(OUT, "claude-ja.json");
  const mt = (await exists(mtPath)) ? JSON.parse(await readFile(mtPath, "utf8")) : { texts: {}, labels: {} };
  const items = buildItems(ja, en, game, gameJa, { texts: mt.texts || {}, labels: mt.labels || {} });
  console.log(`Items: ${items.length} (event ${items.filter((i) => i.event).length}, untranslated ${items.filter((i) => !i.ja).length}), version ${version}`);

  await mkdir(OUT, { recursive: true });
  const itemsPath = join(OUT, "items.json"), histPath = join(OUT, "history.json");
  const prevDoc = (await exists(itemsPath)) ? JSON.parse(await readFile(itemsPath, "utf8")) : null;
  const prevItems = prevDoc?.items || null;
  if (prevItems && items.length < prevItems.length * 0.5) throw new Error(`Item count dropped from ${prevItems.length} to ${items.length}; keeping the previous data`);

  // Icons
  const iconDir = join(ROOT, "items/icons");
  await mkdir(iconDir, { recursive: true });
  let fetched = 0;
  for (const it of items) {
    const file = join(iconDir, `${it.id}.webp`);
    if (!LOCAL && it.icon_url && !(await exists(file))) {
      try { await writeFile(file, await fetchRetry(it.icon_url, "buffer")); fetched++; } catch (err) { console.log(`Icon missing for ${it.name_en}: ${err.message}`); }
    }
    it.icon = await exists(file);
    delete it.icon_url;
  }
  console.log(`Icons downloaded: ${fetched}`);

  // History (starts with the first run; nothing before it is known)
  const today = jstDate();
  const hist = (await exists(histPath)) ? JSON.parse(await readFile(histPath, "utf8")) : { started: today, entries: [] };
  if (prevItems) {
    const changes = diffItems(prevItems, items);
    if (changes.length) {
      let entry = hist.entries.find((e) => e.date === today);
      if (!entry) { entry = { date: today, version, items: [] }; hist.entries.push(entry); }
      entry.version = version;
      for (const c of changes) {
        const same = entry.items.find((x) => x.id === c.id);
        if (same) { same.changes.push(...c.changes); same.kinds = [...new Set(same.changes.map((x) => x.kind))]; Object.assign(same, { name: c.name, name_en: c.name_en }); }
        else entry.items.push(c);
      }
      console.log(`Changes today: ${changes.length} items`);
    } else console.log("No changes since the last check.");
  }
  const cutoff = new Date(Date.parse(today + "T00:00:00Z") - (KEEP_DAYS - 1) * 86400e3).toISOString().slice(0, 10);
  hist.entries = hist.entries.filter((e) => e.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date));

  // Keep the item file's timestamp when nothing in it changed.
  const body = { version, items, svgs: Object.fromEntries(Object.entries(svgs).sort()) };
  const same = prevDoc && JSON.stringify({ version: prevDoc.version, items: prevDoc.items, svgs: prevDoc.svgs }) === JSON.stringify(body);
  const doc = { generatedAt: same ? prevDoc.generatedAt : new Date().toISOString(), checkedAt: new Date().toISOString(), ...body };
  await writeFile(itemsPath, JSON.stringify(doc) + "\n");
  await writeFile(histPath, JSON.stringify(hist, null, 1) + "\n");
  const todo = {
    note: "Text with no Japanese in the game data and no translation in claude-ja.json yet. Translate into claude-ja.json (texts by key, labels by English label).",
    texts: Object.entries(missing.texts).map(([key, v]) => ({ key, en: v.en, items: [...new Set(v.items)] })),
    labels: Object.entries(missing.labels).map(([en, v]) => ({ en, items: [...new Set(v.items)] })),
  };
  await writeFile(join(OUT, "untranslated.json"), JSON.stringify(todo, null, 1) + "\n");
  console.log(`Untranslated: ${todo.texts.length} texts, ${todo.labels.length} labels`);
  console.log(`Wrote ${itemsPath} and ${histPath}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
