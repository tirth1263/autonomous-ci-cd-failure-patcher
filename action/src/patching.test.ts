import { describe, expect, it } from "vitest";
import { buildPatchPrompt, compactLogs, extractSignalLines, parsePatchPlan } from "./patching";

describe("patching helpers", () => {
  it("extracts useful failure signal lines", () => {
    const signals = extractSignalLines(`
      Running tests
      TypeError: Cannot read properties of undefined
      PASS src/healthy.test.ts
      Error: production build failed
    `);

    expect(signals).toEqual([
      "TypeError: Cannot read properties of undefined",
      "Error: production build failed",
    ]);
  });

  it("parses fenced JSON model output", () => {
    const plan = parsePatchPlan(`\`\`\`json
      {
        "analysis": "Fix missing null guard.",
        "patch": "diff --git a/src/a.ts b/src/a.ts",
        "tests": ["npm test"],
        "confidence": 88
      }
    \`\`\``);

    expect(plan.analysis).toBe("Fix missing null guard.");
    expect(plan.tests).toEqual(["npm test"]);
    expect(plan.confidence).toBe(88);
  });

  it("builds a compact prompt with file context", () => {
    const prompt = buildPatchPrompt({
      logs: compactLogs("Error: firebase emulator port unavailable"),
      verifyCommand: "npm run build",
      affectedFiles: [{ path: "src/firebase.ts", content: "export const projectId = 'demo';" }],
    });

    expect(prompt).toContain("npm run build");
    expect(prompt).toContain("--- FILE: src/firebase.ts ---");
    expect(prompt).toContain("firebase emulator port unavailable");
  });
});
