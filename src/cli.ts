#!/usr/bin/env node
import * as fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";
import { configSchema, outside } from "./config.js";
import { operator } from "./operator.js";
import { parseSettings } from "./settings.js";
import { policySchema, readOnlyPolicy } from "./policy.js";
const help = `Obsidian MCP — Node.js 24+
  obsidian-mcp init --vault /path/to/vault [--config /path/config.yaml] [--write] [--inbox Inbox] [--timezone UTC] [--auto-create Inbox/]
  obsidian-mcp serve [--config /path/config.yaml] [--transport http|stdio]
  obsidian-mcp config validate | health
  obsidian-mcp permissions list | revoke --id GRANT_ID
  obsidian-mcp permissions explain --path Inbox/Note.md --action create|edit|delete [--actor HASH --chat HASH --token-scope read-write]
  obsidian-mcp operations list | inspect --id OPERATION_ID
  obsidian-mcp operations approve --id OPERATION_ID [--reject]
  obsidian-mcp operations reconcile --id OPERATION_ID --outcome applied|not-applied --offline
  obsidian-mcp trash list | restore --id RECOVERY_ID --offline
  obsidian-mcp locks clear --name write.lock|capture.lock --offline
  obsidian-mcp embeddings build   (needs EMBEDDINGS_URL and EMBEDDINGS_MODEL)
All commands accept --config. Defaults to ~/.config/obsidian-mcp/config.yaml.
Init creates one YAML file. Default access is read-only.
HTTPS requires an OAuth issuer and TLS certificate. Stdio uses local process access.
`;
async function main() {
  const { values: v, positionals: p } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string" },
      transport: { type: "string" },
      vault: { type: "string" },
      write: { type: "boolean" },
      inbox: { type: "string" },
      timezone: { type: "string" },
      "auto-create": { type: "string", multiple: true },
      id: { type: "string" },
      path: { type: "string" },
      action: { type: "string" },
      actor: { type: "string" },
      chat: { type: "string" },
      offline: { type: "boolean" },
      reject: { type: "boolean" },
      outcome: { type: "string" },
      "token-scope": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !p.length) {
    console.log(help);
    return;
  }
  const file = path.resolve(
    v.config ?? path.join(homedir(), ".config/obsidian-mcp/config.yaml"),
  );
  const command = p.join(" ");
  if (
    ![
      "init",
      "serve",
      "config validate",
      "health",
      "permissions list",
      "permissions revoke",
      "permissions explain",
      "operations list",
      "operations inspect",
      "operations approve",
      "operations reconcile",
      "trash list",
      "trash restore",
      "locks clear",
      "embeddings build",
    ].includes(command)
  )
    throw Error("Unknown command. Use --help.");
  if (command === "init") {
    if (!v.vault) throw Error("init requires --vault /path/to/vault");
    const vault = fs.realpathSync(path.resolve(v.vault));
    if (!fs.statSync(vault).isDirectory())
      throw Error("Vault must be a directory");
    outside(vault, file);
    const state = path.join(path.dirname(file), "state");
    outside(vault, state);
    const settings = parseSettings({
      capture: { directory: v.inbox ?? "Inbox", timezone: v.timezone ?? "UTC" },
    });
    const policy = {
      ...readOnlyPolicy,
      approve_existing: true,
      approval_mode: "chat",
      auto_create_directories: v.write
        ? (v["auto-create"] ?? [settings.capture.directory]).map((d) =>
            d === "*" ? d : d.replace(/\/$/, "") + "/",
          )
        : [],
      grant_ttl_hours: 24,
      approval_ttl_minutes: 15,
      write: v.write
        ? (v["auto-create"] ?? [settings.capture.directory]).map((d) =>
            d === "*" ? d : d.replace(/\/$/, "") + "/",
          )
        : [],
    };
    policySchema.parse(policy);
    const config = {
      version: 1,
      server: { vault, state, host: "127.0.0.1", port: 18741 },
      settings,
      policy,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, stringify(config), { flag: "wx", mode: 0o600 });
    console.log(
      `Configuration: ${file}\nLocal setup: obsidian-mcp serve --transport stdio --config ${JSON.stringify(file)}`,
    );
    return;
  }
  const c = configSchema.parse(
    parse(fs.readFileSync(file, "utf8"), { maxAliasCount: 0 }),
  );
  const resolve = (value: string) => path.resolve(path.dirname(file), value);
  const vault = fs.realpathSync(resolve(c.server.vault)),
    state = resolve(c.server.state);
  if (!fs.statSync(vault).isDirectory())
    throw Error("Vault must be a directory");
  outside(vault, file);
  outside(vault, state);
  if (c.server.sync_status_file)
    outside(vault, resolve(c.server.sync_status_file));
  if (command !== "serve") {
    console.log(
      JSON.stringify(
        await operator(command, v, {
          vault,
          state,
          policy: c.policy,
          settings: c.settings,
          syncStatus: c.server.sync_status_file
            ? resolve(c.server.sync_status_file)
            : undefined,
        }),
        null,
        2,
      ),
    );
    return;
  }
  Object.assign(process.env, {
    VAULT_PATH: vault,
    PLUGIN_JOURNAL_PATH: path.join(state, "journal"),
    POLICY_PATH: file,
    SETTINGS_PATH: file,
    HOST: c.server.host,
    PORT: String(c.server.port),
    SYNC_STATUS_PATH: c.server.sync_status_file
      ? resolve(c.server.sync_status_file)
      : "",
  });
  if (v.transport && !["http", "stdio"].includes(v.transport))
    throw Error("Transport must be http or stdio");
  // Transport modules start serving on load, so they must load after the environment above is set.
  await import(v.transport === "stdio" ? "./server.js" : "./http.js");
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Command failed");
  process.exitCode = 1;
});
