#!/usr/bin/env node
import { startStdioServer } from "../src/mcp.mjs";
import { parseProxyCliArgs, startMcpProxy } from "../src/proxy.mjs";
import { runToggleCli } from "../src/toggle.mjs";

const args = process.argv.slice(2);
if (args[0] === "--proxy" || args[0] === "proxy") {
  const opts = parseProxyCliArgs(args.slice(1));
  startMcpProxy(opts);
} else if (args.length > 0) {
  const res = runToggleCli(args);
  process.exitCode = res.exitCode;
} else {
  startStdioServer();
}
