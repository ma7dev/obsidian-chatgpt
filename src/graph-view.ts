/** MCP Apps resource for show_graph_tool. Self-contained: no external scripts, styles or requests. */
export const GRAPH_VIEW_URI = "ui://obsidian-vault/graph.html";
export const GRAPH_VIEW_MIME = "text/html;profile=mcp-app";

export const GRAPH_VIEW_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Note graph</title>
<style>
  :root { color-scheme: light dark; --bg: #ffffff; --fg: #1f2328; --muted: #6e7781;
    --edge: rgba(110,119,129,.45); --center: #7c3aed; --d1: #2563eb; --d2: #0891b2; --d3: #64748b;
    --panel: rgba(246,248,250,.95); --border: #d0d7de; }
  :root[data-theme="dark"] { --bg: #171717; --fg: #e6edf3; --muted: #8b949e; --edge: rgba(139,148,158,.4);
    --center: #a78bfa; --d1: #60a5fa; --d2: #22d3ee; --d3: #94a3b8; --panel: rgba(33,38,45,.95); --border: #30363d; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg);
    font: 13px/1.4 var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif); }
  #wrap { position: relative; height: 480px; overflow: hidden; }
  svg { width: 100%; height: 100%; cursor: grab; touch-action: none; }
  svg.dragging { cursor: grabbing; }
  line { stroke: var(--edge); stroke-width: 1.2; }
  line.hot { stroke: var(--center); stroke-width: 2; }
  circle { stroke: var(--bg); stroke-width: 1.5; cursor: pointer; }
  circle.selected { stroke: var(--fg); stroke-width: 2.5; }
  text { fill: var(--fg); font-size: 11px; pointer-events: none; paint-order: stroke;
    stroke: var(--bg); stroke-width: 3px; stroke-linejoin: round; }
  #panel { position: absolute; left: 12px; bottom: 12px; right: 12px; max-width: 420px; padding: 10px 12px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px; display: none; }
  #panel .path { font-weight: 600; word-break: break-word; }
  #panel .meta { color: var(--muted); margin: 2px 0 8px; }
  button { font: inherit; padding: 4px 10px; margin-right: 6px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
  button:focus-visible { outline: 2px solid var(--center); outline-offset: 1px; }
  #status { position: absolute; top: 44px; left: 12px; color: var(--muted); }
  #search { position: absolute; top: 8px; left: 12px; width: min(320px, calc(100% - 200px)); z-index: 2; }
  #q { box-sizing: border-box; width: 100%; font: inherit; padding: 5px 9px; border-radius: 6px;
    border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
  #q:focus-visible { outline: 2px solid var(--center); outline-offset: 1px; }
  #hits { list-style: none; margin: 4px 0 0; padding: 4px; background: var(--bg); border: 1px solid var(--border);
    border-radius: 8px; max-height: 260px; overflow: auto; }
  #hits:empty { display: none; }
  #hits button { display: block; width: 100%; margin: 0; text-align: left; border: 0; background: none; }
  #hits button:hover { background: var(--bg); }
  #hits .dir { color: var(--muted); font-size: 11px; }
  #legend { position: absolute; top: 8px; right: 12px; color: var(--muted); display: flex; gap: 10px; }
  #legend span::before { content: ""; display: inline-block; width: 9px; height: 9px; border-radius: 50%;
    margin-right: 4px; background: var(--c); vertical-align: -1px; }
</style>
</head>
<body>
<div id="wrap">
  <svg id="graph" role="img" aria-label="Graph of linked notes"><g id="view"><g id="edges"></g><g id="nodes"></g></g></svg>
  <form id="search" role="search">
    <input id="q" type="search" placeholder="Find a note…" aria-label="Find a note" autocomplete="off">
    <ul id="hits" aria-label="Matching notes"></ul>
  </form>
  <div id="status" role="status">Waiting for graph data…</div>
  <div id="legend" aria-hidden="true">
    <span style="--c: var(--center)">note</span><span style="--c: var(--d1)">1 hop</span>
    <span style="--c: var(--d2)">2 hops</span><span style="--c: var(--d3)">3+</span>
  </div>
  <div id="panel" role="region" aria-label="Selected note">
    <div class="path" id="p-path"></div>
    <div class="meta" id="p-meta"></div>
    <button id="p-open" type="button">Open in Obsidian</button>
    <button id="p-expand" type="button">Show its links</button>
  </div>
</div>
<script>
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.getElementById("graph"), view = document.getElementById("view");
  const edgesEl = document.getElementById("edges"), nodesEl = document.getElementById("nodes");
  const status = document.getElementById("status"), panel = document.getElementById("panel");
  const state = { nodes: new Map(), edges: new Map(), selected: null, center: null };
  let nextId = 1, zoom = { x: 0, y: 0, k: 1 };
  const pending = new Map();

  function send(message) { window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*"); }
  function request(method, params) {
    const id = nextId++;
    send({ id, method, params });
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      setTimeout(() => { if (pending.delete(id)) reject(new Error("No answer from the app")); }, 30000);
    });
  }
  window.addEventListener("message", (event) => {
    const m = event.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message || "Request failed")) : p.resolve(m.result);
      return;
    }
    if (m.method === "ui/notifications/tool-result") load(m.params && m.params.structuredContent, true);
    if (m.method === "ui/notifications/host-context-changed") theme(m.params);
  });
  function theme(context) {
    if (context && context.theme) document.documentElement.dataset.theme = context.theme;
    const vars = context && context.styles && context.styles.variables;
    if (vars) for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, String(v));
  }

  const label = (p) => p.replace(/\\.md$/, "").split("/").pop();
  const short = (s) => (s.length > 28 ? s.slice(0, 27) + "…" : s);
  const color = (d) => ["var(--center)", "var(--d1)", "var(--d2)"][d] || "var(--d3)";

  function load(data, replace) {
    if (!data || !Array.isArray(data.nodes)) { status.textContent = "No graph data in this result."; return; }
    if (replace) { state.nodes.clear(); state.edges.clear(); state.center = data.path; }
    const origin = state.nodes.get(data.path);
    const base = origin ? origin.distance : 0;
    for (const n of data.nodes) {
      const known = state.nodes.get(n.path);
      const distance = base + n.distance;
      if (known) { known.distance = Math.min(known.distance, distance); continue; }
      const a = Math.random() * Math.PI * 2, r = 40 + 60 * distance;
      state.nodes.set(n.path, { path: n.path, url: n.url, distance, links_in: n.links_in, links_out: n.links_out,
        x: (origin ? origin.x : 0) + Math.cos(a) * r, y: (origin ? origin.y : 0) + Math.sin(a) * r, vx: 0, vy: 0 });
    }
    for (const e of data.edges || []) state.edges.set(e.from + "\\u0000" + e.to, e);
    layout(); draw();
    status.textContent = state.nodes.size + " notes, " + state.edges.size + " links" + (data.truncated ? " (limit reached)" : "");
  }

  function layout() {
    const nodes = [...state.nodes.values()], edges = [...state.edges.values()];
    for (let step = 0; step < 300; step++) {
      const heat = 1 - step / 300;
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy || 0.01;
        const f = 7000 / d2, d = Math.sqrt(d2);
        dx /= d; dy /= d; a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const e of edges) {
        const a = state.nodes.get(e.from), b = state.nodes.get(e.to);
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 0.01, f = (d - 120) * 0.02;
        a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        n.vx -= n.x * 0.004; n.vy -= n.y * 0.004;
        const cap = 20 * heat + 0.5, v = Math.hypot(n.vx, n.vy);
        if (v > cap) { n.vx *= cap / v; n.vy *= cap / v; }
        if (n.path !== state.center) { n.x += n.vx; n.y += n.vy; }
        n.vx *= 0.6; n.vy *= 0.6;
      }
    }
    const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
    const box = svg.getBoundingClientRect(), pad = 60;
    const w = Math.max(1, Math.max(...xs) - Math.min(...xs)), h = Math.max(1, Math.max(...ys) - Math.min(...ys));
    zoom.k = Math.min(2, Math.min((box.width - pad * 2) / w, (box.height - pad * 2) / h));
    zoom.x = box.width / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * zoom.k;
    zoom.y = box.height / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * zoom.k;
  }

  function draw() {
    view.setAttribute("transform", "translate(" + zoom.x + "," + zoom.y + ") scale(" + zoom.k + ")");
    edgesEl.replaceChildren(); nodesEl.replaceChildren();
    const near = new Set([state.center, state.selected]);
    for (const e of state.edges.values()) {
      if (e.from === state.selected) near.add(e.to);
      if (e.to === state.selected) near.add(e.from);
    }
    const degree = (n) => (n.links_in || 0) + (n.links_out || 0);
    const ranked = [...state.nodes.values()].sort((a, b) => degree(b) - degree(a));
    const labelled = state.nodes.size <= 30 ? null : new Set(ranked.slice(0, 12).map((n) => n.path));
    const ordered = [...state.nodes.values()].sort((a, b) => (near.has(a.path) ? 1 : 0) - (near.has(b.path) ? 1 : 0));
    for (const e of state.edges.values()) {
      const a = state.nodes.get(e.from), b = state.nodes.get(e.to);
      if (!a || !b) continue;
      const line = document.createElementNS(NS, "line");
      line.setAttribute("x1", a.x); line.setAttribute("y1", a.y); line.setAttribute("x2", b.x); line.setAttribute("y2", b.y);
      if (state.selected && (e.from === state.selected || e.to === state.selected)) line.classList.add("hot");
      edgesEl.append(line);
    }
    for (const n of ordered) {
      const g = document.createElementNS(NS, "g");
      const c = document.createElementNS(NS, "circle");
      const r = n.path === state.center ? 10 : 5 + Math.min(6, Math.sqrt((n.links_in || 0) + (n.links_out || 0)));
      c.setAttribute("cx", n.x); c.setAttribute("cy", n.y); c.setAttribute("r", r);
      c.setAttribute("fill", color(n.distance)); c.setAttribute("tabindex", "0"); c.setAttribute("role", "button");
      c.setAttribute("aria-label", label(n.path));
      if (n.path === state.selected) c.classList.add("selected");
      const title = document.createElementNS(NS, "title"); title.textContent = n.path; c.append(title);
      c.addEventListener("click", (ev) => { ev.stopPropagation(); select(n.path); });
      c.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); select(n.path); } });
      const t = document.createElementNS(NS, "text");
      g.append(c);
      if (!labelled || labelled.has(n.path) || near.has(n.path)) {
        t.setAttribute("x", n.x + r + 3); t.setAttribute("y", n.y + 4);
        t.style.fontSize = (11 / Math.min(1, zoom.k)).toFixed(1) + "px"; t.textContent = short(label(n.path));
        g.append(t);
      }
      nodesEl.append(g);
    }
  }

  function select(name) {
    state.selected = name;
    const n = state.nodes.get(name);
    document.getElementById("p-path").textContent = name;
    document.getElementById("p-meta").textContent =
      (n.distance === 0 ? "Starting note" : n.distance + " hop" + (n.distance > 1 ? "s" : "") + " away") +
      " · " + (n.links_out || 0) + " links out · " + (n.links_in || 0) + " links in";
    panel.style.display = "block";
    draw();
  }

  document.getElementById("p-open").addEventListener("click", () => {
    const n = state.nodes.get(state.selected);
    if (n && n.url) request("ui/open-link", { url: n.url }).catch((e) => (status.textContent = e.message));
  });
  document.getElementById("p-expand").addEventListener("click", async () => {
    const name = state.selected;
    status.textContent = "Loading links of " + label(name) + "…";
    try {
      const result = await request("tools/call", { name: "get_note_neighborhood_tool", arguments: { path: name, depth: 1, limit: 60 } });
      const data = result && (result.structuredContent || JSON.parse(result.content[0].text));
      load(data, false);
    } catch (e) { status.textContent = "Could not load links: " + e.message; }
  });

  const q = document.getElementById("q"), hits = document.getElementById("hits");
  let searchTimer = 0, searchRun = 0;
  async function search() {
    const query = q.value.trim(), run = ++searchRun;
    if (query.length < 2) { hits.replaceChildren(); return; }
    const tool = (name, args) => request("tools/call", { name, arguments: args })
      .then((r) => r && (r.structuredContent || JSON.parse(r.content[0].text)));
    const [byName, byWords] = await Promise.allSettled([
      tool("resolve_note_tool", { name: query }),
      tool("find_notes_tool", { query, mode: "keyword", limit: 8 }),
    ]);
    if (run !== searchRun) return;
    if (byName.status === "rejected" && byWords.status === "rejected") {
      status.textContent = "Search failed: " + byName.reason.message; return;
    }
    const n = byName.status === "fulfilled" ? byName.value : {};
    const w = byWords.status === "fulfilled" ? byWords.value : {};
    const found = [...new Set([n.path, ...(n.other_matches || []), ...(n.suggestions || []),
      ...((w.results || []).map((r) => r.path))].filter(Boolean))].slice(0, 8);
    hits.replaceChildren(...(found.length ? found.map(hit) : [empty()]));
  }
  function hit(name) {
    const li = document.createElement("li"), b = document.createElement("button"), dir = document.createElement("div");
    b.type = "button"; b.textContent = label(name);
    dir.className = "dir"; dir.textContent = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
    b.append(dir); b.addEventListener("click", () => center(name)); li.append(b);
    return li;
  }
  function empty() { const li = document.createElement("li"); li.className = "dir"; li.textContent = "No matching notes"; return li; }
  async function center(name) {
    hits.replaceChildren(); q.value = "";
    status.textContent = "Loading graph around " + label(name) + "…";
    try {
      const result = await request("tools/call", { name: "show_graph_tool", arguments: { path: name } });
      const data = result && (result.structuredContent || JSON.parse(result.content[0].text));
      load(data, true); select(name);
    } catch (e) { status.textContent = "Could not load graph: " + e.message; }
  }
  q.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 250); });
  q.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { q.value = ""; hits.replaceChildren(); }
    if (ev.key === "ArrowDown") { const first = hits.querySelector("button"); if (first) { ev.preventDefault(); first.focus(); } }
  });
  hits.addEventListener("keydown", (ev) => {
    const items = [...hits.querySelectorAll("button")], i = items.indexOf(document.activeElement);
    if (ev.key === "ArrowDown" && i < items.length - 1) { ev.preventDefault(); items[i + 1].focus(); }
    if (ev.key === "ArrowUp") { ev.preventDefault(); (i > 0 ? items[i - 1] : q).focus(); }
    if (ev.key === "Escape") { hits.replaceChildren(); q.focus(); }
  });
  document.getElementById("search").addEventListener("submit", (ev) => {
    ev.preventDefault(); clearTimeout(searchTimer);
    const first = hits.querySelector("button");
    first ? first.click() : search();
  });

  let drag = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (ev.target !== svg && ev.target.tagName !== "line") return;
    drag = { x: ev.clientX - zoom.x, y: ev.clientY - zoom.y }; svg.classList.add("dragging");
    svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    zoom.x = ev.clientX - drag.x; zoom.y = ev.clientY - drag.y;
    view.setAttribute("transform", "translate(" + zoom.x + "," + zoom.y + ") scale(" + zoom.k + ")");
  });
  svg.addEventListener("pointerup", () => { drag = null; svg.classList.remove("dragging"); });
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const box = svg.getBoundingClientRect(), mx = ev.clientX - box.left, my = ev.clientY - box.top;
    const k = Math.min(4, Math.max(0.2, zoom.k * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
    zoom.x = mx - ((mx - zoom.x) * k) / zoom.k; zoom.y = my - ((my - zoom.y) * k) / zoom.k; zoom.k = k;
    view.setAttribute("transform", "translate(" + zoom.x + "," + zoom.y + ") scale(" + zoom.k + ")");
  }, { passive: false });
  svg.addEventListener("click", () => { state.selected = null; panel.style.display = "none"; draw(); });

  if (location.hash.startsWith("#data=")) {
    try { load(JSON.parse(decodeURIComponent(location.hash.slice(6))), true); } catch { status.textContent = "Bad preview data."; }
  }
  if (window.parent !== window)
    request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "obsidian-graph", version: "1" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    }).then((result) => {
      theme(result && result.hostContext);
      send({ method: "ui/notifications/initialized", params: {} });
      send({ method: "ui/notifications/size-changed", params: { height: 480 } });
    }).catch(() => { status.textContent = "This app does not show interactive views; see the text result."; });
})();
</script>
</body>
</html>`;
