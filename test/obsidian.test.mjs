import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer } from "../dist/factory.js";
import { Vault } from "../dist/vault.js";
import { insertUnderHeading } from "../dist/sections.js";
import { setTaskStatus } from "../dist/tasks.js";
import { formatDate, renderTemplate } from "../dist/lookup.js";
import { formatWarnings } from "../dist/format-check.js";
import { queryBase } from "../dist/obsidian-files.js";
import { findNotes } from "../dist/ranked-search.js";
import { capture } from "../dist/capture.js";
import { parseSettings } from "../dist/settings.js";
import { dailyNote } from "../dist/lookup.js";
import { obsidianUrl } from "../dist/note-index.js";

const policy = {
  version: 1,
  read: ["*"],
  write: ["*"],
  deny: ["Private/"],
  deny_write_names: ["AGENTS.md"],
  approval_mode: "chat",
  missing_chat_approval: "operation",
  auto_create_directories: ["Inbox/"],
};

const HOME = [
  "---",
  "tags: [hub]",
  "aliases: [Start]",
  "---",
  "# Home",
  "See [[Ideas/Graph]] and [[Missing note]] and ![[pic.png]].",
  "",
  "## Tasks",
  "- [ ] write tests",
  "- [x] ship",
  "",
  "## Later",
  "later text ^later-1",
  "",
].join("\n");

const FILES = {
  "Home.md": HOME,
  "Ideas/Graph.md":
    "# Graph\nGraphs connect notes. #topic/graph\nLinks to [[Ideas/Search]].\n",
  "Ideas/Search.md":
    "---\nstatus: draft\npriority: 2\n---\n# Search\nBM25 ranks relevance for search queries. Search search.\n",
  "Lonely.md": "No links here.",
  "Private/Secret.md": "[[Home]] secret plans #hidden-tag",
  "Templates/Meeting.md": "# {{title}}\nDate: {{date}} {{time:HH:mm}}\n",
  "Daily/2026-12-11.md": "# Today",
  "Boards/Map.canvas": JSON.stringify({
    nodes: [
      {
        id: "a",
        type: "text",
        text: "Idea card",
        x: 0,
        y: 0,
        width: 100,
        height: 50,
      },
      {
        id: "b",
        type: "file",
        file: "Ideas/Graph.md",
        x: 200,
        y: 0,
        width: 100,
        height: 50,
      },
      {
        id: "c",
        type: "file",
        file: "Private/Secret.md",
        x: 400,
        y: 0,
        width: 100,
        height: 50,
      },
    ],
    edges: [{ id: "e", fromNode: "a", toNode: "b", label: "explains" }],
  }),
  "Views/Drafts.base": [
    "filters:",
    "  and:",
    '    - file.inFolder("Ideas")',
    "views:",
    "  - type: table",
    "    name: Drafts",
    "    filters: 'status == \"draft\"'",
    "    order: [file.name, status]",
    "  - type: table",
    "    name: Bad",
    "    filters: 'file.backlinks.length > 1'",
  ].join("\n"),
  ".obsidian/daily-notes.json": JSON.stringify({
    folder: "Daily",
    format: "YYYY-MM-DD",
  }),
  ".obsidian/templates.json": JSON.stringify({ folder: "Templates" }),
};

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "obsidian-features-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "vault");
  for (const [name, content] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  const policyFile = path.join(dir, "policy.json");
  await fs.writeFile(policyFile, JSON.stringify(policy));
  const env = { ...process.env };
  process.env.VAULT_PATH = root;
  process.env.PLUGIN_JOURNAL_PATH = path.join(dir, "journal");
  process.env.POLICY_PATH = policyFile;
  delete process.env.SETTINGS_PATH;
  t.after(() => {
    process.env = env;
  });
  const server = createServer("alice", "chat");
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${JSON.stringify(r)}`);
    return JSON.parse(r.content[0].text);
  };
  const approve = async (pending) => {
    if (pending.status !== "approval_required") return pending;
    return call("approve_operation_tool", {
      approval_id: pending.approval_id,
      approve: true,
    });
  };
  return {
    root,
    call,
    raw,
    approve,
    vault: new Vault(root, path.join(dir, "j2"), policy),
  };
}

test("graph tools follow links and never expose notes hidden by policy", async (t) => {
  const { call } = await setup(t);
  const seen = [];
  const run = async (name, args) => {
    const value = await call(name, args);
    seen.push(value);
    return value;
  };
  const out = await run("get_outgoing_links_tool", { path: "Home.md" });
  assert.deepEqual(
    out.links.map((l) => l.path),
    ["Ideas/Graph.md"],
  );
  assert.deepEqual(out.unresolved, [{ link: "Missing note", count: 1 }]);
  assert.deepEqual(out.attachments, ["pic.png"]);

  const unresolved = await run("find_link_issues_tool", { kind: "unresolved" });
  assert.deepEqual(unresolved.items, [
    { link: "Missing note", count: 1, sources: ["Home.md"] },
  ]);
  const orphans = await run("find_link_issues_tool", { kind: "orphans" });
  assert.ok(
    orphans.items.includes("Home.md"),
    "only a hidden note links to Home",
  );
  assert.ok(orphans.items.includes("Lonely.md"));
  assert.ok(!orphans.items.includes("Ideas/Graph.md"));
  const deadEnds = await run("find_link_issues_tool", {
    kind: "dead_ends",
    directory: "Ideas",
  });
  assert.deepEqual(deadEnds.items, ["Ideas/Search.md"]);

  const hood = await run("get_note_neighborhood_tool", {
    path: "Home.md",
    depth: 2,
  });
  assert.deepEqual(
    hood.nodes.map((n) => [n.path, n.distance]),
    [
      ["Home.md", 0],
      ["Ideas/Graph.md", 1],
      ["Ideas/Search.md", 2],
    ],
  );
  assert.deepEqual(hood.edges, [
    { from: "Home.md", to: "Ideas/Graph.md" },
    { from: "Ideas/Graph.md", to: "Ideas/Search.md" },
  ]);
  const limited = await run("get_note_neighborhood_tool", {
    path: "Home.md",
    depth: 3,
    limit: 2,
  });
  assert.equal(limited.nodes.length, 2);
  assert.equal(limited.truncated, true);
  const incoming = await run("get_note_neighborhood_tool", {
    path: "Home.md",
    direction: "in",
  });
  assert.deepEqual(
    incoming.nodes.map((n) => n.path),
    ["Home.md"],
  );

  const route = await run("find_link_path_tool", {
    from: "Ideas/Search.md",
    to: "Home.md",
  });
  assert.equal(route.found, true);
  assert.deepEqual(
    route.path.map((p) => [p.path, p.via]),
    [
      ["Ideas/Search.md", undefined],
      ["Ideas/Graph.md", "linked_from"],
      ["Home.md", "linked_from"],
    ],
  );
  const none = await run("find_link_path_tool", {
    from: "Lonely.md",
    to: "Home.md",
  });
  assert.equal(none.found, false);
  assert.ok(!JSON.stringify(seen).includes("Private"), "hidden notes leaked");
  assert.ok(!JSON.stringify(seen).includes("Secret"), "hidden notes leaked");
});

test("graph tools reject hidden or missing notes", async (t) => {
  const { raw } = await setup(t);
  const denied = await raw("get_note_neighborhood_tool", {
    path: "Private/Secret.md",
  });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /denied/);
  const missing = await raw("get_outgoing_links_tool", { path: "Nope.md" });
  assert.equal(missing.isError, true);
});

test("tags, ranked search, name lookup and daily notes", async (t) => {
  const { call } = await setup(t);
  const tags = await call("list_tags_tool", {});
  assert.deepEqual(
    tags.tags.map((x) => x.tag).sort(),
    ["hub", "topic/graph"],
    "inline and property tags, nothing from hidden notes",
  );
  const nested = await call("list_tags_tool", { tag: "#Topic" });
  assert.deepEqual(
    nested.notes.map((n) => n.path),
    ["Ideas/Graph.md"],
  );

  const ranked = await call("find_notes_tool", { query: "search relevance" });
  assert.equal(ranked.results[0].path, "Ideas/Search.md");
  assert.equal(ranked.results[0].heading, "Search");
  assert.match(ranked.results[0].snippet, /BM25 ranks relevance/);
  assert.ok(ranked.results[0].score > 0);
  const byAlias = await call("find_notes_tool", { query: "start" });
  assert.equal(byAlias.results[0].path, "Home.md");
  const filtered = await call("find_notes_tool", {
    properties: { status: "Draft" },
  });
  assert.deepEqual(
    filtered.results.map((r) => r.path),
    ["Ideas/Search.md"],
  );
  const recent = await call("find_notes_tool", { directory: "Ideas" });
  assert.deepEqual(recent.results.map((r) => r.path).sort(), [
    "Ideas/Graph.md",
    "Ideas/Search.md",
  ]);
  const tagged = await call("find_notes_tool", {
    query: "notes",
    tag: "topic",
  });
  assert.deepEqual(
    tagged.results.map((r) => r.path),
    ["Ideas/Graph.md"],
  );
  const nothing = await call("find_notes_tool", { query: "secret plans" });
  assert.equal(nothing.total, 0, "hidden note text is never searched");

  assert.equal(
    (await call("resolve_note_tool", { name: "Start" })).path,
    "Home.md",
  );
  const link = await call("resolve_note_tool", { name: "[[Graph|shown]]" });
  assert.equal(link.path, "Ideas/Graph.md");
  assert.equal(link.matched_by, "link");
  const fuzzy = await call("resolve_note_tool", { name: "Grap" });
  assert.equal(fuzzy.path, null);
  assert.deepEqual(fuzzy.suggestions, ["Ideas/Graph.md"]);

  const daily = await call("get_daily_note_tool", { date: "2026-12-11" });
  assert.equal(daily.path, "Daily/2026-12-11.md");
  assert.equal(daily.exists, true);
  assert.match(daily.revision, /^[0-9a-f]{64}$/);
  const later = await call("get_daily_note_tool", { date: "2027-01-02" });
  assert.equal(later.exists, false);
});

test("sections, tasks, canvas, bases, templates and format guide", async (t) => {
  const { call, raw } = await setup(t);
  const section = await call("read_note_section_tool", {
    path: "Home.md",
    target: "Tasks",
  });
  assert.equal(section.content, "## Tasks\n- [ ] write tests\n- [x] ship\n\n");
  assert.equal(section.line, 8);
  const block = await call("read_note_section_tool", {
    path: "Home.md",
    target: "^later-1",
  });
  assert.equal(block.content, "later text ^later-1");
  const nestedHeading = await call("read_note_section_tool", {
    path: "Home.md",
    target: "Home#Later",
  });
  assert.match(nestedHeading.content, /^## Later\nlater text/);
  const missing = await raw("read_note_section_tool", {
    path: "Home.md",
    target: "Nope",
  });
  assert.match(missing.content[0].text, /Heading not found/);

  const open = await call("list_tasks_tool", {});
  assert.deepEqual(
    open.tasks.map((x) => [x.path, x.line, x.status, x.text]),
    [["Home.md", 9, " ", "write tests"]],
  );
  const all = await call("list_tasks_tool", { status: "all", query: "SHIP" });
  assert.deepEqual(
    all.tasks.map((x) => x.text),
    ["ship"],
  );

  const canvas = await call("read_canvas_tool", { path: "Boards/Map.canvas" });
  assert.equal(canvas.nodes.length, 3);
  assert.equal(canvas.nodes[0].text, "Idea card");
  assert.equal(canvas.nodes[1].file, "Ideas/Graph.md");
  assert.equal(canvas.nodes[2].file, null);
  assert.equal(canvas.nodes[2].file_hidden, true);
  assert.deepEqual(canvas.edges, [
    { id: "e", from: "a", to: "b", label: "explains" },
  ]);
  const listed = await call("list_notes_tool", { kind: "canvas" });
  assert.deepEqual(listed.notes, ["Boards/Map.canvas"]);

  const base = await call("query_base_tool", { path: "Views/Drafts.base" });
  assert.equal(base.view.name, "Drafts");
  assert.deepEqual(
    base.rows.map((r) => r.values),
    [{ "file.name": "Search", status: "draft" }],
  );
  const bad = await raw("query_base_tool", {
    path: "Views/Drafts.base",
    view: "Bad",
  });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /Unsupported Bases filter/);
  const wrongType = await raw("read_canvas_tool", { path: "Home.md" });
  assert.match(wrongType.content[0].text, /Invalid \.canvas path/);

  const templates = await call("list_templates_tool", {});
  assert.deepEqual(templates.templates, ["Templates/Meeting.md"]);
  const guide = await call("get_markdown_guide_tool", {});
  assert.match(guide.guide, /\[!note\]/);
  const read = await call("read_note_tool", { path: "Home.md" });
  assert.equal(read.url, "obsidian://open?vault=vault&file=Home");
});

test("template capture, format warnings and heading or task edits", async (t) => {
  const { call, raw, approve } = await setup(t);
  const made = await call("capture_note_tool", {
    title: "Team sync",
    content: "Agenda",
    request_id: "template-1",
    template: "Templates/Meeting.md",
  });
  assert.equal(made.saved, true);
  assert.match(made.url, /^obsidian:\/\/open\?vault=vault&file=Inbox/);
  const note = await call("read_note_tool", { path: made.path });
  assert.match(
    note.content,
    /^# Team sync\nDate: \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\nAgenda$/,
  );
  const again = await call("capture_note_tool", {
    title: "Team sync",
    content: "Agenda",
    request_id: "template-1",
    template: "Templates/Meeting.md",
  });
  assert.equal(again.path, made.path);
  assert.equal(again.revision, made.revision);
  const inbox = await call("list_notes_tool", { directory: "Inbox" });
  assert.equal(inbox.notes.filter((n) => n.includes("Team sync")).length, 1);

  const warned = await call("capture_note_tool", {
    title: "Messy",
    content: "> [!wat] Odd\n```js\n[[No such note]]\nunclosed",
    request_id: "format-1",
  });
  assert.deepEqual(
    warned.format_warnings.map((w) => w.kind).sort(),
    ["unclosed_code_block", "unknown_callout"],
    "links inside the unclosed code block are not checked",
  );
  const linked = await call("capture_note_tool", {
    title: "Linky",
    content: "[[No such note]] and [[Home]]",
    request_id: "format-2",
  });
  assert.deepEqual(
    linked.format_warnings.map((w) => w.kind),
    ["unresolved_link"],
  );
  const clean = await call("capture_note_tool", {
    title: "Clean",
    content: "> [!tip] Fine\n[[Home]]",
    request_id: "format-3",
  });
  assert.equal(clean.format_warnings, undefined);
  const checked = await call("check_note_format_tool", { path: "Home.md" });
  assert.deepEqual(
    checked.warnings.map((w) => w.kind),
    ["unresolved_link"],
  );

  let home = await call("read_note_tool", { path: "Home.md" });
  await approve(
    await call("insert_under_heading_tool", {
      path: "Home.md",
      heading: "Tasks",
      content: "- [ ] review",
      expected_revision: home.revision,
    }),
  );
  home = await call("read_note_tool", { path: "Home.md" });
  assert.match(home.content, /- \[x\] ship\n- \[ \] review\n\n## Later/);
  await approve(
    await call("set_task_status_tool", {
      path: "Home.md",
      line: 9,
      expected_revision: home.revision,
    }),
  );
  home = await call("read_note_tool", { path: "Home.md" });
  assert.match(home.content, /- \[x\] write tests\n/);
  const stale = await raw("set_task_status_tool", {
    path: "Home.md",
    line: 10,
    status: " ",
    expected_revision: "0".repeat(64),
  });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /Revision conflict/);
});

test("insert under heading handles start, end of file, nesting and CRLF", () => {
  const doc = "# A\nintro\n\n## B\nb text\n\n\n## C\nc text";
  assert.equal(
    insertUnderHeading(doc, "B", "new", "end"),
    "# A\nintro\n\n## B\nb text\nnew\n\n## C\nc text",
  );
  assert.equal(
    insertUnderHeading(doc, "B", "first", "start"),
    "# A\nintro\n\n## B\nfirst\nb text\n\n\n## C\nc text",
  );
  assert.equal(
    insertUnderHeading(doc, "C", "last\n", "end"),
    "# A\nintro\n\n## B\nb text\n\n\n## C\nc text\nlast\n",
  );
  assert.equal(
    insertUnderHeading(doc, "A", "after b and c", "end"),
    doc + "\nafter b and c\n",
    "a top heading's section runs to the next heading of the same level",
  );
  assert.equal(
    insertUnderHeading("# A\r\nx\r\n# B\r\n", "A", "y\nz", "end"),
    "# A\r\nx\r\ny\r\nz\r\n\r\n# B\r\n",
  );
  assert.equal(
    insertUnderHeading("# Only", "Only", "x", "start"),
    "# Only\nx\n",
  );
  assert.throws(() => insertUnderHeading(doc, "Z", "x", "end"), /not found/);
  assert.throws(() => insertUnderHeading(doc, "^id", "x", "end"), /heading/);
});

test("task status edits only real task lines", () => {
  const doc =
    "- [ ] a\n  - [ ] nested\n> - [ ] quoted\n1. [ ] numbered\n- plain";
  assert.equal(setTaskStatus(doc, 1, "x").split("\n")[0], "- [x] a");
  assert.equal(setTaskStatus(doc, 2, "x").split("\n")[1], "  - [x] nested");
  assert.equal(setTaskStatus(doc, 4, "/").split("\n")[3], "1. [/] numbered");
  assert.throws(() => setTaskStatus(doc, 5, "x"), /not a task/);
  assert.throws(() => setTaskStatus(doc, 99, "x"), /not a task/);
  assert.equal(setTaskStatus("- [x] done\r\n", 1, " "), "- [ ] done\r\n");
});

test("date formats and template variables", () => {
  assert.equal(formatDate("2026-12-11", "YYYY-MM-DD"), "2026-12-11");
  assert.equal(
    formatDate("2026-12-11", "dddd, MMMM D YYYY"),
    "Friday, December 11 2026",
  );
  assert.equal(formatDate("2026-03-05", "YY/M/D ddd MMM"), "26/3/5 Thu Mar");
  assert.equal(
    formatDate("2026-12-11", "[Week of] YYYY-MM-DD"),
    "Week of 2026-12-11",
  );
  assert.equal(
    formatDate("2026-12-11", "YYYY/MM/YYYY-MM-DD"),
    "2026/12/2026-12-11",
  );
  assert.throws(() => formatDate("2026-12-11", "YYYY-ww"), /Unsupported/);
  const at = new Date("2026-12-11T21:05:00Z");
  assert.equal(
    renderTemplate(
      "{{title}} {{date}} {{time}} {{ date:dddd }} {{time:h:mm A}}",
      "T",
      at,
      "Asia/Riyadh",
    ),
    "T 2026-12-12 00:05 Saturday 12:05 AM",
  );
});

test("format warnings for properties, block IDs and fences", async (t) => {
  const { vault } = await setup(t);
  const kinds = async (content) =>
    (await formatWarnings(vault, "X.md", content)).map((w) => w.kind);
  assert.deepEqual(await kinds("---\na: [\n---\nbody"), ["invalid_properties"]);
  assert.deepEqual(await kinds("---\na: 1\nbody"), ["invalid_properties"]);
  assert.deepEqual(await kinds("one ^id1\n\ntwo ^id1"), ["duplicate_block_id"]);
  assert.deepEqual(await kinds("text ^bad_id"), ["invalid_block_id"]);
  assert.deepEqual(await kinds("```\n> [!wat]\n```\n> [!INFO] ok"), []);
  assert.deepEqual(await kinds("footnote[^1]\n\n[^1]: note"), []);
  assert.deepEqual(await kinds("![[pic.png]] [[Home#Tasks]] [[#Local]]"), []);
});

test("bases filters: tags, not, or, numbers and fail-closed parsing", async (t) => {
  const { root, vault } = await setup(t);
  const write = (body) => fs.writeFile(path.join(root, "Views/T.base"), body);
  const rows = async () =>
    (await queryBase(vault, "Views/T.base")).rows.map((r) => r.path);
  await write(
    "filters:\n  or:\n    - file.hasTag(\"hub\")\n    - 'priority >= 2'\n",
  );
  assert.deepEqual(await rows(), ["Home.md", "Ideas/Search.md"]);
  await write(
    'filters:\n  not:\n    - file.inFolder("Ideas")\n    - file.inFolder("Templates")\n    - file.inFolder("Daily")\n',
  );
  assert.deepEqual(await rows(), ["Home.md", "Lonely.md"]);
  await write('filters: file.hasLink("Ideas/Search")\n');
  assert.deepEqual(await rows(), ["Ideas/Graph.md"]);
  await write("filters: '!file.hasProperty(\"status\") && x'\n");
  await assert.rejects(queryBase(vault, "Views/T.base"), /Unsupported/);
  await write(
    "filters: 'priority > 1'\nviews:\n  - type: table\n    name: V\n    order: [file.name, formula.cost]\n",
  );
  const result = await queryBase(vault, "Views/T.base", "V");
  assert.deepEqual(
    result.rows.map((r) => r.values),
    [{ "file.name": "Search", "formula.cost": null }],
  );
  assert.match(result.note, /Formula/);
  await write("filters: [\n");
  await assert.rejects(queryBase(vault, "Views/T.base"), /not valid YAML/);
  await assert.rejects(
    vault.resolve("Views/T.base", true, ".base"),
    /Only Markdown/,
  );
});

test("ranked search finds rare terms and validates input", async (t) => {
  const { vault } = await setup(t);
  const result = await findNotes(vault, { query: "bm25" });
  assert.equal(result.total, 1);
  assert.equal(result.results[0].path, "Ideas/Search.md");
  await assert.rejects(findNotes(vault, { query: "!!!" }), /letter or number/);
  await assert.rejects(findNotes(vault, { query: "x".repeat(1025) }), /1024/);
});

test("template captures stay idempotent when the clock moves", async (t) => {
  const { vault } = await setup(t);
  const template = (key) => ({
    key,
    render: (at) => `made ${at.toISOString()}`,
  });
  const first = await capture(
    vault,
    "Clock",
    "",
    "clock-1",
    "Inbox",
    () => new Date("2026-12-11T10:00:00Z"),
    template("T@1"),
  );
  const again = await capture(
    vault,
    "Clock",
    "",
    "clock-1",
    "Inbox",
    () => new Date("2026-12-11T10:07:00Z"),
    template("T@1"),
  );
  assert.equal(again.already_exists, true);
  assert.equal(again.path, first.path);
  assert.equal(
    (await vault.readWhole(first.path)).content,
    "made 2026-12-11T10:00:00.000Z",
  );
  await assert.rejects(
    capture(vault, "Clock", "", "clock-1", "Inbox", undefined, template("T@2")),
    /different capture content/,
  );
});

test("obsidian settings override vault config and are strict", async (t) => {
  const { root } = await setup(t);
  const settings = parseSettings({
    obsidian: {
      vault_name: "My Vault",
      daily_notes: { folder: "Journal", format: "YYYY/MM/DD ddd" },
    },
  });
  const v = new Vault(root, path.join(root, "..", "j3"), policy, settings);
  assert.equal(
    obsidianUrl(v, "Ideas/A B.md"),
    "obsidian://open?vault=My%20Vault&file=Ideas%2FA%20B",
  );
  const daily = await dailyNote(v, "2026-12-11");
  assert.equal(daily.path, "Journal/2026/12/11 Fri.md");
  assert.equal(daily.exists, false);
  assert.throws(() => parseSettings({ obsidian: { other: 1 } }));
  assert.throws(() =>
    parseSettings({ obsidian: { daily_notes: { folder: "../x" } } }),
  );
  const hidden = new Vault(
    root,
    path.join(root, "..", "j4"),
    policy,
    parseSettings({
      obsidian: { daily_notes: { folder: "Private" } },
    }),
  );
  await assert.rejects(dailyNote(hidden, "2026-12-11"), /denied/);
});
