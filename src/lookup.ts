import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import {
  indexNotes,
  noteAliases,
  obsidianUrl,
  INDEX_SCOPE,
} from "./note-index.js";
import type { Vault } from "./vault.js";

const CONFIG_BYTES = 64 * 1024;

/** Turns a wikilink-style name or alias into a note path, like Obsidian's quick switcher. */
export async function resolveNote(vault: Vault, name: string) {
  const index = await indexNotes(vault);
  const clean = name
    .trim()
    .replace(/^\[\[|\]\]$/g, "")
    .split("|")[0]
    .split("#")[0]
    .trim();
  if (!clean) throw Error("Name must contain text");
  const byLink = index.resolver.resolve(clean, "");
  const lower = clean.toLowerCase();
  const byAlias = [...index.notes.values()]
    .filter((note) => noteAliases(note).some((a) => a.toLowerCase() === lower))
    .map((note) => note.path);
  const matches = [...new Set([...(byLink ? [byLink] : []), ...byAlias])];
  const suggestions = matches.length
    ? []
    : index.paths
        .filter((p) =>
          path.posix.basename(p, ".md").toLowerCase().includes(lower),
        )
        .slice(0, 10);
  return {
    name: clean,
    path: matches[0] ?? null,
    matched_by: byLink ? "link" : byAlias.length ? "alias" : null,
    other_matches: matches.slice(1, 10),
    suggestions,
    url: matches[0] ? obsidianUrl(vault, matches[0]) : null,
    complete: index.complete,
    scope: INDEX_SCOPE,
  };
}

/** The daily note path for a date, from server settings or Obsidian's daily-notes settings. */
export async function dailyNote(vault: Vault, date?: string) {
  const config =
    vault.settings.obsidian?.daily_notes ??
    (await obsidianConfig(vault, "daily-notes.json"));
  const folder = String(config?.folder ?? "").replace(/^\/+|\/+$/g, "");
  const format = String(config?.format || "YYYY-MM-DD");
  const day = date ?? today(vault.settings.capture.timezone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isRealDate(day))
    throw Error("date must be YYYY-MM-DD");
  const name = (folder ? folder + "/" : "") + formatDate(day, format) + ".md";
  await vault.resolve(name);
  const exists = await vault
    .readWhole(name)
    .then((note) => note.revision)
    .catch((e: any) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
  return {
    date: day,
    path: name,
    exists: exists !== null,
    revision: exists,
    folder,
    format,
    url: obsidianUrl(vault, name),
    hint: exists
      ? "Read it with read_note_tool; edit with append or insert tools"
      : "Not created yet. Create it in Obsidian, or ask the owner to allow writing there",
  };
}

/** Notes in the templates folder (server settings or Obsidian's Templates settings). */
export async function listTemplates(vault: Vault) {
  const folder = await templatesFolder(vault);
  if (!folder)
    return {
      folder: null,
      templates: [],
      hint: "No templates folder is configured in Obsidian or in server settings",
    };
  return { folder, templates: await vault.list(folder) };
}

/** Fills Obsidian core-template variables: {{title}}, {{date}}, {{time}}, with optional :FORMAT. */
export function renderTemplate(
  template: string,
  title: string,
  timestamp: Date,
  timezone: string,
) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(timestamp)
      .map((p) => [p.type, p.value]),
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return template.replace(
    /\{\{\s*(title|date|time)(?::([^}]*))?\s*\}\}/g,
    (_, name: string, format?: string) => {
      if (name === "title") return title;
      if (name === "date")
        return formatDate(day, format?.trim() || "YYYY-MM-DD");
      return formatTime(parts.hour, parts.minute, format?.trim() || "HH:mm");
    },
  );
}

export async function templatesFolder(vault: Vault) {
  const configured =
    vault.settings.obsidian?.templates_folder ??
    (await obsidianConfig(vault, "templates.json"))?.folder;
  return typeof configured === "string" && configured.trim()
    ? configured.trim().replace(/^\/+|\/+$/g, "")
    : null;
}

/** Moment.js-style date format, limited to the common tokens. */
export function formatDate(day: string, format: string) {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const month = (style: "long" | "short") =>
    date.toLocaleString("en-US", { month: style, timeZone: "UTC" });
  const weekday = (style: "long" | "short") =>
    date.toLocaleString("en-US", { weekday: style, timeZone: "UTC" });
  const tokens: Record<string, string> = {
    YYYY: String(y),
    YY: String(y).slice(-2),
    MMMM: month("long"),
    MMM: month("short"),
    MM: String(m).padStart(2, "0"),
    M: String(m),
    DD: String(d).padStart(2, "0"),
    D: String(d),
    dddd: weekday("long"),
    ddd: weekday("short"),
  };
  return format.replace(
    /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|([A-Za-z])/g,
    (match, literal?: string, unknown?: string) => {
      if (literal !== undefined) return literal;
      if (unknown) throw Error(`Unsupported date format token: ${unknown}`);
      return tokens[match];
    },
  );
}

function formatTime(hour: string, minute: string, format: string) {
  const h = Number(hour);
  return format.replace(/\[([^\]]*)\]|HH|H|mm|hh|h|A|a/g, (match, literal) => {
    if (literal !== undefined) return literal;
    switch (match) {
      case "HH":
        return hour;
      case "H":
        return String(h);
      case "mm":
        return minute;
      case "hh":
        return String(h % 12 || 12).padStart(2, "0");
      case "h":
        return String(h % 12 || 12);
      case "A":
        return h < 12 ? "AM" : "PM";
      default:
        return h < 12 ? "am" : "pm";
    }
  });
}

function today(timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isRealDate(day: string) {
  const date = new Date(day + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
  );
}

/** Reads one small JSON file from the vault's `.obsidian` folder; never follows symlinks. */
async function obsidianConfig(
  vault: Vault,
  file: string,
): Promise<Record<string, unknown> | null> {
  const full = path.join(await fs.realpath(vault.root), ".obsidian", file);
  let handle;
  try {
    handle = await fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > CONFIG_BYTES) return null;
    const data = JSON.parse(await handle.readFile("utf8"));
    return data && typeof data === "object" && !Array.isArray(data)
      ? data
      : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
