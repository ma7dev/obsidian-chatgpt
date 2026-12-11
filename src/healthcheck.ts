import { get } from "node:https";

// Container-local probe. The certificate names the public host, not loopback, and no credentials are sent.
const host = ["::", "::1"].includes(process.env.HOST ?? "")
  ? "::1"
  : "127.0.0.1";
get(
  {
    host,
    port: Number(process.env.PORT ?? "18741"),
    path: "/healthz",
    rejectUnauthorized: false,
    timeout: 5000,
  },
  (res) => {
    res.resume();
    process.exit(res.statusCode === 200 ? 0 : 1);
  },
)
  .on("timeout", () => process.exit(1))
  .on("error", () => process.exit(1));
