import assert from "node:assert/strict";
import { test } from "node:test";
import { merge } from "../index.js";

test("merges nested records", () => {
  assert.deepEqual(merge({ a: { b: 1 } }, { a: { c: 2 } }), { a: { b: 1, c: 2 } });
});
test("ignores prototype keys", () => {
  assert.equal(Object.hasOwn(merge({}, JSON.parse('{"__proto__":{"x":1}}')), "x"), false);
});

