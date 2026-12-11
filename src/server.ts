import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./factory.js";

await serveStdio(() => createServer(), { legacy: "reject" });
