import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./factory.js";

// Desktop apps such as Cursor still open stdio with the 2025 handshake; stdio needs no token either way.
await serveStdio(() => createServer(), { legacy: "serve" });
