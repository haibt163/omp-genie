import assert from "node:assert/strict";
import { test } from "node:test";
import { issue, verify } from "../server.js";

test("valid token", () => {
  assert.equal(verify(issue({ id: "u1" })), true);
});

