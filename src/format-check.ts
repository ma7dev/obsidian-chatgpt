import {
  parseFrontmatterBlock,
  parseMetadata,
} from "./upstream/parseMetadata.js";
import { createLinkResolver } from "./upstream/linkResolution.js";
import type { Vault } from "./vault.js";

const CALLOUT_TYPES = new Set([
  "note",
  "abstract",
  "summary",
  "tldr",
  "info",
  "todo",
  "tip",
  "hint",
  "important",
  "success",
  "check",
  "done",
  "question",
  "help",
  "faq",
  "warning",
  "caution",
  "attention",
  "failure",
  "fail",
  "missing",
  "danger",
  "error",
  "bug",
  "example",
  "quote",
  "cite",
]);

const MAX_WARNINGS = 50;

/** Obsidian-specific problems that still save fine but render or link badly. */
export async function checkFormat(vault: Vault, name: string) {
  const note = await vault.readWhole(name);
  return {
    path: name,
    revision: note.revision,
    warnings: await formatWarnings(vault, name, note.content),
  };
}

export async function formatWarnings(
  vault: Vault,
  name: string,
  content: string,
) {
  const warnings: FormatWarning[] = [];
  const add = (warning: FormatWarning) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(warning);
  };
  const block = parseFrontmatterBlock(content);
  if (block && block.data === null)
    add({
      kind: "invalid_properties",
      line: 1,
      message: "Properties YAML does not parse; Obsidian will ignore it",
    });
  else if (!block && /^\uFEFF?---[ \t]*\r?\n/.test(content))
    add({
      kind: "invalid_properties",
      line: 1,
      message: "Properties block has no closing ---",
    });
  const lines = content.split(/\r?\n/);
  let fence: string | null = null,
    fenceLine = 0;
  const blockIds = new Map<string, number>();
  lines.forEach((line, i) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) {
        fence = marker;
        fenceLine = i + 1;
      } else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = null;
      return;
    }
    if (fence) return;
    const callout = /^\s*(?:>\s*)+\[!([^\]]*)\]/.exec(line)?.[1];
    if (callout !== undefined && !CALLOUT_TYPES.has(callout.toLowerCase()))
      add({
        kind: "unknown_callout",
        line: i + 1,
        message: `Callout type "${callout}" is not built in; it shows as a plain note callout`,
      });
    const id = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(line)?.[1];
    if (id) {
      if (blockIds.has(id))
        add({
          kind: "duplicate_block_id",
          line: i + 1,
          message: `Block ID ^${id} is already used on line ${blockIds.get(id)}`,
        });
      else blockIds.set(id, i + 1);
    }
    const rawId = /(?:^|\s)\^(\S+)\s*$/.exec(line)?.[1];
    if (rawId && !/^[A-Za-z0-9-]+$/.test(rawId))
      add({
        kind: "invalid_block_id",
        line: i + 1,
        message: "Block IDs may use only Latin letters, numbers and dashes",
      });
  });
  if (fence)
    add({
      kind: "unclosed_code_block",
      line: fenceLine,
      message:
        "Code block is never closed; the rest of the note renders as code",
    });
  let meta;
  try {
    meta = parseMetadata(content);
  } catch {
    return warnings;
  }
  const resolver = createLinkResolver(await vault.list());
  for (const link of [...(meta.links ?? []), ...(meta.embeds ?? [])]) {
    const file = link.link.split(/[#|]/)[0].trim();
    if (!file || /\.(?!md$)[A-Za-z0-9]+$/i.test(file)) continue;
    if (!resolver.resolve(link.link, name))
      add({
        kind: "unresolved_link",
        line: link.position.start.line + 1,
        message: `[[${file}]] does not match a visible note; Obsidian will offer to create it`,
      });
  }
  return warnings;
}

export const MARKDOWN_GUIDE = `Obsidian Flavored Markdown, short guide.

Links
- Link a note: [[Note name]]. Show other text: [[Note name|shown text]].
- Link a heading: [[Note name#Heading]]. Link a block: [[Note name#^block-id]].
- Use the note's name without .md. Use a path only when two notes share a name.
- Standard links also work: [text](Folder/Note%20name.md).

Embeds
- Put ! before a link to show the content inline: ![[Note name]], ![[Note name#Heading]].
- Images and files: ![[picture.png]], ![[picture.png|300]] (width), ![[doc.pdf#page=3]].

Block IDs
- End a paragraph with a space and ^my-id to make it linkable.
- For lists, quotes and tables, put ^my-id on its own line after a blank line.
- Use only letters, numbers and dashes. Each ID must be unique in the note.

Callouts
- > [!note] Optional title
  > Body text, which can hold links and embeds.
- Built-in types: note, abstract (summary, tldr), info, todo, tip (hint, important),
  success (check, done), question (help, faq), warning (caution, attention),
  failure (fail, missing), danger (error), bug, example, quote (cite).
- Foldable: > [!tip]- starts closed, > [!tip]+ starts open. Nest with more >.

Properties
- YAML at the very top, between two --- lines.
- tags: [project, reading]   aliases: [Other name]   cssclasses: [wide]
- Link from a property with quotes: related: "[[Other note]]".
- Dates as YYYY-MM-DD. Use lists, not comma-separated text, for many values.

Tags and tasks
- Inline tags: #project or nested #project/alpha. No spaces; not only numbers.
- Tasks: - [ ] to do, - [x] done.

Other
- Highlight: ==text==. Comment hidden in reading view: %%text%%.
- Footnote: text[^1] and later [^1]: note.
- Math: $inline$ and $$block$$. Diagrams: a mermaid code block.
`;

interface FormatWarning {
  kind:
    | "invalid_properties"
    | "unknown_callout"
    | "duplicate_block_id"
    | "invalid_block_id"
    | "unclosed_code_block"
    | "unresolved_link";
  line: number;
  message: string;
}
