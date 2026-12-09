// npm run eval:retrieval        the REAL model (bge-m3 over Workers AI's REST API)
// npm run eval:retrieval:ci     the offline test embedder, with minimums: exits 1 if
//                               the score drops. Needs no network and no token.
//
// Asks every question in evals/retrieval.json to its company's policy set
// (policies/<set>/), ranks the passages by meaning and scores the ranking.
// No database is touched, and nothing secret is printed.
//
// Options:
//   --embedder=real|test   default real (needs WORKERS_AI_ACCOUNT_ID and
//                          WORKERS_AI_API_TOKEN in the env file)
//   --at=<threshold>       score the answers at this threshold (default: the
//                          recommended one)
//   --min-top1=<n>         fail unless at least n answerable questions rank the
//                          right rule first
//   --min-hit3=<n>         fail unless at least n have it in the top 3
//   --min-accuracy=<0..1>  fail unless the accuracy at --at is at least this
import { readFile } from "node:fs/promises";
import { embedViaRest, testEmbed } from "../lib/embedding.mjs";
import { rankQuestions, rankingQuality, recommendThreshold, scoreAt, thresholdGrid } from "../lib/retrieval-eval.mjs";
import { readPolicySet } from "./load-company-content.mjs";

const options = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith("--"))
    .map((arg) => {
      const [key, value = "true"] = arg.slice(2).split("=");
      return [key, value];
    }),
);
const embedder = options.embedder ?? "real";
if (!["real", "test"].includes(embedder)) {
  console.error('--embedder must be "real" or "test".');
  process.exit(1);
}

const { questions } = JSON.parse(await readFile(new URL("../evals/retrieval.json", import.meta.url), "utf8"));
const policySets = {};
for (const name of new Set(questions.map((q) => q.policySet))) policySets[name] = await readPolicySet(name);

const embedTexts =
  embedder === "test"
    ? async (texts) => testEmbed(texts)
    : (texts) => embedViaRest(texts, { accountId: process.env.WORKERS_AI_ACCOUNT_ID, apiToken: process.env.WORKERS_AI_API_TOKEN });

let rows;
try {
  rows = await rankQuestions({ questions, policySets, embedTexts });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const pct = (n, total) => `${n}/${total}`;
const scores = thresholdGrid().map((t) => scoreAt(rows, t));
const recommended = recommendThreshold(scores);
const at = options.at ? Number(options.at) : recommended;
const chosen = scoreAt(rows, at);
const quality = rankingQuality(rows);

console.log(`Embedder: ${embedder === "real" ? "@cf/baai/bge-m3 (real)" : "offline test embedder"}. ${rows.length} questions.\n`);
console.log("Per question (best = score of the closest rule, * = right rule ranked first):");
for (const row of rows) {
  const expected = row.expect ? `${row.expect.document}:${row.expect.line}` : "(not covered)";
  const got = row.top.map((p) => `${p.document}:${p.line}`).join(", ");
  console.log(
    `  ${row.expect ? (row.top1 ? "*" : " ") : "-"} ${row.id.padEnd(34)} best ${row.best.toFixed(3)}  expect ${expected.padEnd(14)} top3 ${got}`,
  );
}
console.log("\nRanking quality, whatever the threshold:");
console.log(`  right rule first (top-1): ${pct(quality.top1, quality.answerable)}   in the top 3 (hit@3): ${pct(quality.hit3, quality.answerable)}`);
for (const group of [...new Set(rows.map((r) => r.group))]) {
  const q = rankingQuality(rows.filter((r) => r.group === group));
  console.log(`    group ${group}: top-1 ${pct(q.top1, q.answerable)}, hit@3 ${pct(q.hit3, q.answerable)}`);
}
console.log("\nAnswer or abstain, by threshold (a good answer ranks right AND scores at or above it; a not-covered question must score below it):");
console.log("  threshold  answered right  abstained right  accuracy");
for (const s of scores) {
  console.log(
    `  ${s.threshold.toFixed(2)}       ${pct(s.answeredRight, s.answerable).padEnd(15)} ${pct(s.abstainedRight, s.notCovered).padEnd(16)} ${(s.accuracy * 100).toFixed(0)}%${s.threshold === recommended ? "   <- recommended (middle of the best)" : ""}`,
  );
}
console.log(`\nAt threshold ${at.toFixed(2)}: accuracy ${(chosen.accuracy * 100).toFixed(0)}% (${chosen.answeredRight + chosen.abstainedRight}/${rows.length}).`);

const failures = [];
if (options["min-top1"] && quality.top1 < Number(options["min-top1"])) failures.push(`top-1 ${quality.top1} is below the minimum ${options["min-top1"]}`);
if (options["min-hit3"] && quality.hit3 < Number(options["min-hit3"])) failures.push(`hit@3 ${quality.hit3} is below the minimum ${options["min-hit3"]}`);
if (options["min-accuracy"] && chosen.accuracy < Number(options["min-accuracy"])) {
  failures.push(`accuracy ${chosen.accuracy.toFixed(3)} at ${at.toFixed(2)} is below the minimum ${options["min-accuracy"]}`);
}
if (failures.length > 0) {
  console.error(`\nRETRIEVAL SCORE DROPPED: ${failures.join("; ")}.`);
  process.exit(1);
}
