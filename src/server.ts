import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./factory.js";

// Desktop apps such as Cursor still open stdio with the 2025 handshake; stdio needs no token either way.
await serveStdio(() => createServer(), { legacy: "serve" });
// Launchers such as npx may not pass the host's stop signal on, so a closed stdin also ends the server.
for (const event of ["end", "close"])
  process.stdin.once(event, () => process.exit(0));
