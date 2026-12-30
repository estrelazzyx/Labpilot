import assert from "node:assert/strict";
import test from "node:test";
import { materialClaimLabels, readMaterialClaims } from "./material-claims.mjs";

const claim = (assessment, refs) => ({ claim: "合成主张", assessment, refs, reason: "合成理由" });
const read = claims => readMaterialClaims({ claims, openIssues: [] }, 4);

test("material evidence labels do not establish entailment and accept provisional cases", () => {
  const rows = [claim("traceable", [1]), claim("insufficient", [2]), claim("conflict", [3, 4]), claim("insufficient", [])];
  assert.deepEqual(read(rows), rows);
  assert.match(materialClaimLabels.traceable, /待核对/);
  assert.match(materialClaimLabels.conflict, /疑似/);
});

test("material claims reject invented and duplicate references, forged verification and one-sided conflict", () => {
  for (const row of [claim("traceable", []), claim("conflict", [3]), claim("conflict", [3, 3]),
    claim("traceable", [0]), claim("traceable", [5]), claim("traceable", ["1"]), claim("verified", [1]),
    { ...claim("traceable", [1]), verified: true }]) {
    assert.throws(() => read([row]), /无效|无法核对/);
  }
});
