// Turn c8's coverage/coverage-summary.json into a Markdown table.
// In GitHub Actions, append the output to $GITHUB_STEP_SUMMARY to show it on the run page.
import { readFileSync } from "node:fs";
import path from "node:path";

const summary = JSON.parse(readFileSync("coverage/coverage-summary.json", "utf8"));
const metrics = ["statements", "branches", "functions", "lines"];

const cell = (m) => {
  const pct = m.total === 0 ? 100 : m.pct;
  const icon = pct >= 90 ? "🟢" : pct >= 70 ? "🟡" : "🔴";
  return `${icon} ${pct.toFixed(1)}% (${m.covered}/${m.total})`;
};

const rows = Object.entries(summary)
  .filter(([file]) => file !== "total")
  .map(([file, data]) => [path.relative(process.cwd(), file), data])
  .sort(([a], [b]) => a.localeCompare(b));

const lines = [
  "## Test coverage",
  "",
  `| File | ${metrics.map((m) => m[0].toUpperCase() + m.slice(1)).join(" | ")} |`,
  `|---|${metrics.map(() => "---").join("|")}|`,
  ...rows.map(([file, data]) => `| \`${file}\` | ${metrics.map((m) => cell(data[m])).join(" | ")} |`),
  `| **Total** | ${metrics.map((m) => `**${cell(summary.total[m])}**`).join(" | ")} |`,
];

console.log(lines.join("\n"));
