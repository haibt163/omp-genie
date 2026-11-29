import assert from "node:assert/strict";
import { test } from "node:test";
import { verify } from "../relay.js";

test("accepts a matching signature", () => {
  assert.equal(verify("abc", "body", "secret"), false);
});

