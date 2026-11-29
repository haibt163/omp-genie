import assert from "node:assert/strict";
import { test } from "node:test";
import { greet } from "../cli.js";

test("greets a name", () => { assert.equal(greet("Ada"), "hello, Ada"); });
test("rejects nothing silently", () => { assert.equal(greet(""), "hello, "); });

