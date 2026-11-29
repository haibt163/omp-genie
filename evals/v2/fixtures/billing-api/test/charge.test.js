import assert from "node:assert/strict";
import { test } from "node:test";
import { charge } from "../src/charge.ts";

test("charges a positive amount", () => {
  assert.match(charge(1999), /19.99/);
  console.log("debug: happy path only");
});

