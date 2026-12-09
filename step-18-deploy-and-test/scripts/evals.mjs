// npm run evals: does the model choose the right tool for each prompt?
//
// Part 1, choice only: the tool definitions come from the staging server's
// tools/list, each prompt goes to the Claude API with them, and the model's
// choice is graded. Nothing is run.
// Part 2, live: the prompts marked "live" (reads only) run with the server
// attached through the MCP connector, which really calls the tools.
//
// Needs, in the git-ignored .dev.vars (see .dev.vars.example):
//   ANTHROPIC_API_KEY   costs money per run
//   EVAL_MCP_URL        the staging server's /mcp URL
//   EVAL_MCP_TOKEN      an access token for it (OBSERVABILITY.md, "Evals")
//   EVAL_MIN_PASS       optional, default 0.9: the pipeline's release gate
// Writes evals/results-automated.md. No key or token is printed or written.
// Exits with 1 when the share of passing prompts (choice and live together)
// is below EVAL_MIN_PASS, which is how CI blocks a release (step 18).
import Anthropic from "@anthropic-ai/sdk";
import { readFile, writeFile } from "node:fs/promises";
import { gradeCall, resultsTable } from "../lib/eval-grade.mjs";

const MODEL = process.env.EVAL_MODEL || "claude-opus-5-5";
const { ANTHROPIC_API_KEY, EVAL_MCP_URL, EVAL_MCP_TOKEN } = process.env;
if (!ANTHROPIC_API_KEY || !EVAL_MCP_URL || !EVAL_MCP_TOKEN) {
  console.error("Set ANTHROPIC_API_KEY, EVAL_MCP_URL and EVAL_MCP_TOKEN in .dev.vars. Nothing was run.");
  process.exit(1);
}

const SYSTEM =
  "You are the sales assistant of a small distribution company. Use the company's tools to answer. " +
  "Today is " + new Date().toISOString().slice(0, 10) + ".";
const PROTOCOL = "2026-07-28";

async function listTools() {
  const response = await fetch(EVAL_MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${EVAL_MCP_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientInfo": { name: "evals", version: "0.18.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`tools/list answered ${response.status}: is EVAL_MCP_TOKEN still valid?`);
  const text = await response.text();
  const body = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:")).slice(5));
  // A host never shows the model a tool meant only for a screen.
  return body.result.tools.filter((t) => t._meta?.ui?.visibility?.includes("model") ?? true);
}

const client = new Anthropic();
const cases = JSON.parse(await readFile(new URL("../evals/prompts.json", import.meta.url), "utf8"));
const listed = await listTools();
const tools = listed.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
// The tool list is the same on every request, so it is cached after the first.
tools[tools.length - 1].cache_control = { type: "ephemeral" };

const common = {
  model: MODEL,
  max_tokens: 16000,
  system: SYSTEM,
  output_config: { effort: "medium" },
  // If safety checks decline a prompt, the API's own fallback model answers.
  fallbacks: "default",
};

const choice = [];
for (const one of cases) {
  const response = await client.beta.messages.create({
    ...common,
    betas: ["server-side-fallback-2026-07-01"],
    tools,
    messages: [{ role: "user", content: one.prompt }],
  });
  const calls = response.content.filter((b) => b.type === "tool_use");
  choice.push({ id: one.id, prompt: one.prompt, ...gradeCall(one, calls) });
  console.log(`choice ${one.id}: ${choice.at(-1).pass ? "pass" : "fail"}`);
}

// Only tools that read, so a live run can't change anything.
const readOnly = Object.fromEntries(
  listed.filter((t) => t.annotations?.readOnlyHint).map((t) => [t.name, { enabled: true }]),
);
const live = [];
for (const one of cases.filter((c) => c.live)) {
  const response = await client.beta.messages.create({
    ...common,
    betas: ["server-side-fallback-2026-07-01", "mcp-client-2025-11-20"],
    mcp_servers: [{ type: "url", url: EVAL_MCP_URL, name: "stockroom", authorization_token: EVAL_MCP_TOKEN }],
    tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: readOnly }],
    messages: [{ role: "user", content: one.prompt }],
  });
  const calls = response.content.filter((b) => b.type === "mcp_tool_use");
  const failed = response.content.some((b) => b.type === "mcp_tool_result" && b.is_error);
  const graded = gradeCall(one, calls);
  live.push({ id: one.id, prompt: one.prompt, ...graded, ...(failed && { pass: false, reason: "a tool returned an error" }) });
  console.log(`live ${one.id}: ${live.at(-1).pass ? "pass" : "fail"}`);
}

const report = [
  "# Automated eval results",
  "",
  `Model: \`${MODEL}\`. Run: ${new Date().toISOString().slice(0, 16)}Z.`,
  "",
  resultsTable("Choice only", choice),
  resultsTable("Live, read-only, through the MCP connector", live),
].join("\n");
await writeFile(new URL("../evals/results-automated.md", import.meta.url), report);
console.log("Written: evals/results-automated.md");

// The release gate (step 18): below the threshold, the pipeline stops.
const MIN_PASS = Number(process.env.EVAL_MIN_PASS ?? "0.9");
const all = [...choice, ...live];
const rate = all.filter((row) => row.pass).length / all.length;
console.log(`Pass rate: ${(rate * 100).toFixed(1)}% (gate ${(MIN_PASS * 100).toFixed(0)}%)`);
if (rate < MIN_PASS) process.exit(1);
