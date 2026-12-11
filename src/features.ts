import os from "node:os";
import type { Settings } from "./settings.js";

export const DEFAULT_MANAGED_MODEL = "ggml-org/embeddinggemma-300M-GGUF";

/** Tools that scan every policy-visible note. Hidden when vault_tools is off. */
export const VAULT_TOOLS = new Set([
  "get_outgoing_links_tool",
  "find_link_issues_tool",
  "get_note_neighborhood_tool",
  "show_graph_tool",
  "find_link_path_tool",
  "list_tags_tool",
  "find_notes_tool",
  "find_similar_notes_tool",
  "resolve_note_tool",
  "list_tasks_tool",
  "query_base_tool",
]);

/**
 * Effective switches for features that cost memory or CPU. A preset sets the
 * defaults and each field overrides it: light turns them all off, standard
 * turns on everything except search by meaning (on only when EMBEDDINGS_URL
 * is set), and full turns everything on.
 */
export function resolveFeatures(
  settings: Settings,
  env: NodeJS.ProcessEnv = process.env,
): Features {
  const f = settings.features ?? { preset: "standard" as const };
  const light = f.preset === "light";
  const vaultTools = f.vault_tools ?? !light;
  const base = {
    preset: f.preset,
    scanCache: scanCacheOn(settings),
    vaultTools,
    graphView: vaultTools && (f.graph_view ?? !light),
  };
  const s = f.semantic ?? {};
  const wanted =
    s.enabled ??
    (f.preset === "full" ||
      (f.preset === "standard" && Boolean(env.EMBEDDINGS_URL)));
  if (!wanted) return base;
  if (!vaultTools)
    throw Error("features.semantic needs features.vault_tools to be on");
  const engine = s.engine ?? (env.EMBEDDINGS_URL ? "external" : "managed");
  const build = s.build ?? "background";
  const model =
    s.model ??
    (engine === "external" ? env.EMBEDDINGS_MODEL : DEFAULT_MANAGED_MODEL);
  if (!model)
    throw Error(
      "Search by meaning needs EMBEDDINGS_MODEL or features.semantic.model",
    );
  return {
    ...base,
    semantic: {
      engine,
      build,
      model,
      indexBudgetMs:
        (s.index_budget_seconds ?? (build === "on_search" ? 10 : 0)) * 1000,
      threads:
        s.threads ?? Math.min(8, Math.max(1, Math.floor(os.cpus().length / 2))),
      idleStopMs: (s.idle_stop_minutes ?? 10) * 60_000,
      copyIndexFrom: s.copy_index_from,
    },
  };
}

/** Whether parsed notes are kept in memory between calls. */
export function scanCacheOn(settings: Settings) {
  return settings.features?.scan_cache ?? settings.features?.preset !== "light";
}

export interface Features {
  preset: "light" | "standard" | "full";
  scanCache: boolean;
  vaultTools: boolean;
  graphView: boolean;
  semantic?: SemanticFeature;
}

export interface SemanticFeature {
  engine: "external" | "managed";
  build: "background" | "on_search" | "manual";
  model: string;
  indexBudgetMs: number;
  threads: number;
  idleStopMs: number;
  copyIndexFrom?: string;
}
