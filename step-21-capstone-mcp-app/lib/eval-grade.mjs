// Grading one eval: did the model call an expected tool with the expected
// arguments? Arguments are a subset: extra ones are fine. Text is compared
// without regard to letter case, and a longer sentence containing it counts.
export function gradeCall(expected, calls) {
  const [first] = calls;
  if (!first) return { pass: false, chose: "(no tool)", reason: "no tool was called" };
  const chose = first.name;
  if (!expected.tools.includes(chose)) return { pass: false, chose, reason: `expected ${expected.tools.join(" or ")}` };
  // Arguments are only checked for the first expected tool: they are its own.
  if (chose !== expected.tools[0]) return { pass: true, chose, reason: "" };
  for (const [key, want] of Object.entries(expected.args)) {
    const got = first.input?.[key];
    const same =
      typeof want === "string"
        ? typeof got === "string" && got.toLowerCase().includes(want.toLowerCase())
        : got === want;
    if (!same) return { pass: false, chose, reason: `argument ${key} was ${JSON.stringify(got)}` };
  }
  return { pass: true, chose, reason: "" };
}

export function resultsTable(title, rows) {
  const passed = rows.filter((r) => r.pass).length;
  return [
    `## ${title}: ${passed} of ${rows.length}`,
    "",
    "| # | Prompt | Chose | Result | Note |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.id} | ${r.prompt} | \`${r.chose}\` | ${r.pass ? "pass" : "fail"} | ${r.reason} |`),
    "",
  ].join("\n");
}
