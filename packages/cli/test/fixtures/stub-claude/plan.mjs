// A local CLI fixture. The planner selects a reply by the same JSON Schema it sends Claude.
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const position = args.indexOf("--json-schema");
const schema = position < 0 ? undefined : JSON.parse(args[position + 1]);
const keys = schema?.properties || {};
process.stdin.resume();
process.stdin.once("end", () => {
  if (process.env.PRD_TEST_PLANNER_PID) {
    writeFileSync(process.env.PRD_TEST_PLANNER_PID, String(process.pid));
    setInterval(() => {}, 60000);
    return;
  }
  const spec =
    "# Spec\n\n## Capture {#spec.capture}\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";
  const task = {
    category: "feature",
    dependsOn: [],
    files: ["src/capture.ts"],
    model: "sonnet",
    prdSections: { 0: "prd.capture", __rest__: [] },
    reasoning: "high",
    specSections: { 0: "spec.capture", __rest__: [] },
    title: "Keep a note",
  };
  const reply = !schema
    ? { result: spec }
    : keys.drafts
      ? { structured_output: { drafts: [task] } }
      : keys.summary
        ? {
            structured_output: {
              artifacts: [],
              decisions: [],
              requirements: [],
              summary: "Keep a note.",
              tests: [],
            },
          }
        : keys.statements
          ? { structured_output: { statements: [] } }
          : undefined;
  if (!reply) {
    process.stderr.write("Unexpected planner response schema: " + Object.keys(keys).join(", "));
    process.exitCode = 1;
    return;
  }
  process.stdout.write(JSON.stringify({ is_error: false, ...reply }));
});
