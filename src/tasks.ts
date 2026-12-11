import {
  INDEX_SCOPE,
  inDirectory,
  indexNotes,
  noteTags,
  obsidianUrl,
  tagMatches,
} from "./note-index.js";
import { parseMetadata } from "./upstream/parseMetadata.js";
import type { Vault } from "./vault.js";

const MAX_TASKS = 200;

/** Markdown tasks (`- [ ]`, `- [x]`, …) across visible notes. */
export async function listTasks(
  vault: Vault,
  { status = "open", directory, tag, query }: TaskQuery,
) {
  const index = await indexNotes(vault);
  const needle = query?.toLowerCase();
  const tasks: Task[] = [];
  for (const note of index.notes.values()) {
    if (!inDirectory(note.path, directory)) continue;
    if (tag && !noteTags(note).some((t) => tagMatches(t, tag))) continue;
    const lines = note.content.split(/\r?\n/);
    for (const item of note.meta.listItems ?? []) {
      if (item.task === undefined) continue;
      const isDone = item.task !== " ";
      if ((status === "open" && isDone) || (status === "done" && !isDone))
        continue;
      const line = item.position.start.line;
      const text = taskText(lines[line] ?? "");
      if (needle && !text.toLowerCase().includes(needle)) continue;
      tasks.push({
        path: note.path,
        line: line + 1,
        status: item.task,
        text,
        revision: note.revision,
      });
    }
  }
  tasks.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return {
    status,
    total: tasks.length,
    tasks: tasks
      .slice(0, MAX_TASKS)
      .map((t) => ({ ...t, url: obsidianUrl(vault, t.path) })),
    truncated: tasks.length > MAX_TASKS,
    complete: index.complete,
    scope: INDEX_SCOPE,
  };
}

/** Sets the status character of the task on a 1-based line. */
export function setTaskStatus(content: string, line: number, status: string) {
  const lines = content.split("\n");
  const item = (parseMetadata(content).listItems ?? []).find(
    (i) => i.position.start.line === line - 1 && i.task !== undefined,
  );
  if (!item) throw Error(`Line ${line} is not a task`);
  const updated = lines[line - 1].replace(
    /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)(\])/,
    (_, open, _old, close) => open + status + close,
  );
  if (updated === lines[line - 1]) throw Error(`Line ${line} is not a task`);
  lines[line - 1] = updated;
  return lines.join("\n");
}

function taskText(line: string) {
  return line
    .replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s?/, "")
    .slice(0, 500);
}

export const TASK_STATUSES = ["open", "done", "all"] as const;

interface TaskQuery {
  status?: (typeof TASK_STATUSES)[number];
  directory?: string;
  tag?: string;
  query?: string;
}

interface Task {
  path: string;
  line: number;
  status: string;
  text: string;
  revision: string;
}
