import assert from "node:assert/strict";
import test from "node:test";
import { firstModelProvider, validateFirstModel } from "./first-model";
import type { FirstModelFields } from "./first-model";

const fields: FirstModelFields = {
  address: " http://127.0.0.1:1234/v1/ ", model: " org/model ", api: "openai-completions", apiKey: "",
};

test("derives the display names while keeping service and model identity separate", () => {
  const provider = firstModelProvider(fields, "new-provider");
  assert.equal(provider?.id, "new-provider");
  assert.equal(provider.name, "127.0.0.1");
  assert.equal(provider.baseUrl, "http://127.0.0.1:1234/v1");
  assert.equal(provider.models[0].id, "org/model");
  assert.equal(provider.models[0].name, "org/model");
  assert.equal(provider.apiKey, undefined);
});

test("flags bad service addresses, model IDs and key references beside the corresponding fields", () => {
  for (const address of ["host/v1", "file:///tmp", "http://user:key@localhost/v1", "https://host/v1?key=test",
    "https://host/v1/chat/completions", "https://host/v1/responses/"]) {
    assert.ok(validateFirstModel({ ...fields, address }).errors.address);
  }
  for (const model of ["", "http://localhost/v1", "model id"]) {
    assert.ok(validateFirstModel({ ...fields, model }).errors.model);
  }
  assert.ok(validateFirstModel({ ...fields, apiKey: "$API_KEY" }).errors.apiKey);
  assert.equal(firstModelProvider({ ...fields, apiKey: "$API_KEY" }, "new-provider"), undefined);
});
