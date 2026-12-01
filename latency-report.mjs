// latency-report.mjs
// Reads latency.jsonl (written during calls) and prints the numbers for your resume.
// Run:  node latency-report.mjs

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("latency.jsonl", import.meta.url));
if (!existsSync(file)) {
  console.log("No latency.jsonl yet. Make a few calls first.");
  process.exit(0);
}

const rows = readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

/**
 * percentile: the value below which p% of measurements fall.
 * p50 = median ("typical"), p90 = "9 out of 10 replies are faster than this".
 */
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

/** Print one row of the summary table for a group of replies. */
function summarise(label, group) {
  if (group.length === 0) return console.log(`${label.padEnd(22)} (no data)`);
  const totals = group.map((r) => r.totalMs);
  const avg = (key) => {
    const v = group.map((r) => r[key]).filter((x) => typeof x === "number");
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : "?";
  };
  console.log(
    `${label.padEnd(22)} n=${String(group.length).padEnd(4)}` +
    ` median ${String(percentile(totals, 50)).padStart(5)} ms   p90 ${String(percentile(totals, 90)).padStart(5)} ms` +
    `   | avg turn ${avg("eouMs")} (STT ${avg("sttMs")}) + brain ${avg("llmMs")} + voice ${avg("ttsMs")} ms`
  );
}

const calls = new Set(rows.map((r) => r.callId)).size;
console.log(`${rows.length} replies across ${calls} call(s)\n`);
summarise("All replies", rows);
summarise("Normal replies", rows.filter((r) => !r.usedTool));
summarise("Replies with a tool", rows.filter((r) => r.usedTool));
console.log(`\nUnder 1 second: ${Math.round((rows.filter((r) => r.totalMs < 1000).length / rows.length) * 100)}% of replies`);
