const assert = require("node:assert/strict");
const { test } = require("node:test");
const { add, search } = require("../index.js");

test("finds a document", () => {
  add("1", "hello");
  assert.equal(search("hello").length, 1);
});

