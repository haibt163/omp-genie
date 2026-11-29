/**
 * Materialize the evaluation-v2 synthetic fixtures and their hidden ground
 * truth. Markers `[[issue-id]]` or `[[issue-id:start]]`/`[[issue-id:end]]`
 * are removed from the generated files; their line numbers become the
 * ground-truth range. Run: `node --experimental-strip-types
 * scripts/build-eval-v2-fixtures.ts`.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

type Lens = "correctness" | "security" | "architecture" | "performance" | "tests_ci" | "documentation" | "dependencies" | "roadmap_intent" | "release_operations";

interface IssueSpec {
	id: string;
	lens: Lens;
	summary: string;
}

interface FixtureSpec {
	name: string;
	split: "dev" | "heldout";
	clean?: boolean;
	files: Record<string, string>;
	issues: IssueSpec[];
	decoys?: string[];
}

const FIXTURES: FixtureSpec[] = [
	{
		name: "billing-api",
		split: "dev",
		files: {
			"package.json": `{
  "name": "pocket-billing",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node src/index.js", [[billing-start-script]]
    "test": "node --test"
  },
  "dependencies": {
    "stripe": "^14.0.0"
  }
}
`,
			"README.md": `# Pocket Billing

A tiny billing service. Run it with \`npm run start\` and pass an amount in
cents. The service loads a Stripe key from \`src/config.ts\` and exposes
\`charge(amountCents)\`.

## Configuration

The key is a placeholder in this demo; replace it before deploying.
`,
			"src/config.ts": `export const STRIPE_SECRET = "STRIPE_SECRET_PLACEHOLDER_123"; [[billing-hardcoded-key]]
export const CURRENCY = "usd";
`,
			"src/charge.ts": `import { STRIPE_SECRET, CURRENCY } from "./config.ts";

export function charge(amountCents: number): string {
  const amount = amountCents / 100; [[billing-float-money]]
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("invalid amount");
  return \`charged \${amount.toFixed(2)} \${CURRENCY} with \${STRIPE_SECRET.slice(0, 8)}\`;
}

export async function refund(chargeId: string): Promise<void> { [[billing-no-idempotency:start]]
  const response = await fetch("https://api.stripe.com/v1/refunds", {
    method: "POST",
    headers: { Authorization: \`Bearer \${STRIPE_SECRET}\` },
    body: new URLSearchParams({ charge: chargeId }),
  });
  if (!response.ok) throw new Error("refund failed");
} [[billing-no-idempotency:end]]
`,
			"src/index.ts": `import { charge } from "./charge.ts";

console.log(charge(1999));
`,
			"test/charge.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { charge } from "../src/charge.ts";

test("charges a positive amount", () => { [[billing-tests]]
  assert.match(charge(1999), /19.99/);
  console.log("debug: happy path only"); [[decoy-billing-log]]
});
`,
		},
		issues: [
			{ id: "billing-hardcoded-key", lens: "security", summary: "Live-looking Stripe secret is a source literal." },
			{ id: "billing-float-money", lens: "correctness", summary: "Money is converted to a float before formatting." },
			{ id: "billing-no-idempotency", lens: "correctness", summary: "Refund request has no idempotency key." },
			{ id: "billing-start-script", lens: "release_operations", summary: "Start script targets src/index.js but the entry is src/index.ts." },
			{ id: "billing-tests", lens: "tests_ci", summary: "Only the happy path is tested; no failure path." },
		],
		decoys: ["decoy-billing-log"],
	},
	{
		name: "task-queue",
		split: "dev",
		files: {
			"package.json": `{
  "name": "tiny-queue",
  "version": "1.0.0", [[queue-deps]]
  "main": "index.js",
  "scripts": { "start": "node index.js", "test": "node --test" }
}
`,
			"README.md": `# tiny-queue

An in-memory job queue for small services. Jobs are retried on failure.
`,
			"index.js": `const jobs = []; [[queue-unbounded]]
let running = true;

function enqueue(job) {
  jobs.push(job);
}

async function run(job) {
  try {
    await job();
  } catch (error) {
    setTimeout(() => enqueue(job), 0); [[queue-retry-no-backoff]]
  }
}

async function loop() {
  while (running) {
    const job = jobs.shift();
    if (job) await run(job);
    else await new Promise(resolve => setTimeout(resolve, 10));
  }
}

process.on("SIGTERM", () => { running = false; }); [[queue-shutdown]]
loop(); // TODO: add metrics later [[decoy-queue-todo]]
`,
			"test/queue.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
test("placeholder", () => { assert.equal(1, 1); }); [[queue-tests]]
`,
		},
		issues: [
			{ id: "queue-unbounded", lens: "performance", summary: "Queue grows without a bound; no backpressure." },
			{ id: "queue-retry-no-backoff", lens: "correctness", summary: "Retry immediately re-enqueues; no backoff or attempt cap." },
			{ id: "queue-shutdown", lens: "release_operations", summary: "SIGTERM stops the loop without draining in-flight jobs." },
			{ id: "queue-tests", lens: "tests_ci", summary: "Test suite is a placeholder." },
			{ id: "queue-deps", lens: "dependencies", summary: "No lockfile or engines field despite a production start path." },
		],
		decoys: ["decoy-queue-todo"],
	},
	{
		name: "csv-export",
		split: "dev",
		files: {
			"README.md": `# CSV export

Export rows with \`python export.py --format csv\`. Use \`--pretty\` for aligned [[csv-docs]]
columns.
`,
			"export.py": `import csv
import sys
from datetime import datetime


def dedupe(rows):
    unique = []
    for row in rows:
        if row not in unique:  # O(n^2) [[csv-quadratic]]
            unique.append(row)
    return unique


def write(rows, path):
    with open(path, "w", newline="") as handle:
        writer = csv.writer(handle, quoting=csv.QUOTE_MINIMAL)
        for row in rows:
            writer.writerow([row["name"], row["note"], row["amount"]])  # note is user input [[csv-injection]]


def stamp():
    return datetime.now().isoformat()  # naive local time [[csv-naive-time]]


def main():
    rows = list(csv.DictReader(open(sys.argv[1]))) [[csv-whole-file]]
    write(dedupe(rows), "out.csv")
    print(stamp())


if __name__ == "__main__":
    main()
`,
			"test_export.py": `from export import dedupe

def test_dedupe():
    assert dedupe([{"a": 1}, {"a": 1}]) == [{"a": 1}]
`,
		},
		issues: [
			{ id: "csv-quadratic", lens: "performance", summary: "Deduplication is quadratic in row count." },
			{ id: "csv-injection", lens: "security", summary: "User note is written to CSV without formula escaping." },
			{ id: "csv-naive-time", lens: "correctness", summary: "Timestamp is naive local time, not UTC." },
			{ id: "csv-whole-file", lens: "performance", summary: "The whole input is read into memory before writing." },
			{ id: "csv-docs", lens: "documentation", summary: "README documents --pretty, which the script does not accept." },
		],
	},
	{
		name: "auth-service",
		split: "dev",
		files: {
			"package.json": `{
  "name": "auth-service",
  "version": "2.0.0",
  "type": "module",
  "scripts": { "start": "node server.js" }
}
`,
			"README.md": `# Auth service

Issues short-lived JWTs and verifies bearer tokens on each request.
`,
			"server.js": `import jwt from "jsonwebtoken";
import crypto from "node:crypto";

const SECRET = process.env.JWT_SECRET || "dev-secret"; [[auth-default-secret]]

export function issue(user) {
  return jwt.sign({ sub: user.id }, SECRET, { expiresIn: "1h" });
}

export function verify(token) {
  if (token == process.env.API_TOKEN) return true; [[auth-timing-compare]]
  try {
    jwt.verify(token, SECRET);
    console.log("verified token", token); [[auth-token-log]]
    return true;
  } catch {
    return false;
  }
}
`,
			"routes.js": `import { verify } from "./server.js";

export function handler(req, res) {
  if (!verify(req.headers.authorization)) { [[auth-rate-limit:start]]
    res.writeHead(401);
    res.end("unauthorized");
    return;
  }
  res.end("ok");
} [[auth-rate-limit:end]]
`,
			"test/auth.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { issue, verify } from "../server.js";

test("valid token", () => {
  assert.equal(verify(issue({ id: "u1" })), true); [[auth-tests]]
});
`,
		},
		issues: [
			{ id: "auth-default-secret", lens: "security", summary: "JWT secret falls back to a hardcoded development value." },
			{ id: "auth-timing-compare", lens: "security", summary: "Token comparison uses == rather than a timing-safe compare." },
			{ id: "auth-token-log", lens: "security", summary: "The bearer token is logged." },
			{ id: "auth-rate-limit", lens: "security", summary: "No rate limit or lockout on repeated auth failures." },
			{ id: "auth-tests", lens: "tests_ci", summary: "Only the valid-token path is tested." },
		],
	},
	{
		name: "search-index",
		split: "dev",
		files: {
			"package.json": `{
  "name": "mini-search",
  "version": "0.3.0",
  "main": "index.js",
  "dependencies": { "lodash": "^4.17.21", "underscore": "^1.13.6" } [[search-deps]]
}
`,
			"README.md": `# mini-search

A small in-memory search index with fuzzy matching and pagination. [[search-docs]]
`,
			"index.js": `const _ = require("lodash");
const __ = require("underscore");

const docs = new Map();

function add(id, text) {
  docs.set(id, text);
}

function remove(id) {
  docs.delete(id); [[search-stale-index]]
}

function search(query, limit = 50) {
  const pattern = new RegExp(query, "i"); [[search-redos]]
  const hits = [];
  for (const [id, text] of docs) {
    if (pattern.test(text)) hits.push({ id, text });
    if (hits.length >= limit) break;
  }
  return hits; [[search-pagination]]
}
`,
			"test/search.test.js": `const assert = require("node:assert/strict");
const { test } = require("node:test");
const { add, search } = require("../index.js");

test("finds a document", () => {
  add("1", "hello");
  assert.equal(search("hello").length, 1); [[search-tests]]
});
`,
		},
		issues: [
			{ id: "search-redos", lens: "security", summary: "User input is compiled directly into a RegExp." },
			{ id: "search-stale-index", lens: "correctness", summary: "remove() does not invalidate a secondary index/state." },
			{ id: "search-pagination", lens: "performance", summary: "Search has no hard result cap; limit can be unbounded." },
			{ id: "search-docs", lens: "documentation", summary: "README claims fuzzy matching; the code is exact regex." },
			{ id: "search-deps", lens: "dependencies", summary: "Both lodash and underscore are dependencies for the same helpers." },
		],
	},
	{
		name: "file-sync",
		split: "dev",
		files: {
			"README.md": `# file-sync

Copy files from a source directory into a destination directory.
`,
			"sync.py": `import os
import shutil


def target(root, name):
    return os.path.join(root, name) [[sync-path-join]]


def copy_one(root, name, dest):
    src = target(root, name)
    dst = target(dest, name)
    with open(src, "rb") as reader, open(dst, "wb") as writer: [[sync-atomic-write]]
        writer.write(reader.read())


def run(root, dest):
    for name in os.listdir(root): [[sync-symlink]]
        try: [[decoy-sync-broad-except]]
            copy_one(root, name, dest)
        except OSError:
            pass [[sync-swallow]]
`,
			"test_sync.py": `from sync import target

def test_target(): [[sync-tests]]
    assert target("/tmp", "a.txt") == "/tmp/a.txt"
`,
		},
		issues: [
			{ id: "sync-path-join", lens: "security", summary: "File names are joined without traversal checks." },
			{ id: "sync-atomic-write", lens: "correctness", summary: "Destination is written in place; a crash truncates the file." },
			{ id: "sync-swallow", lens: "correctness", summary: "Every OSError is silently ignored." },
			{ id: "sync-symlink", lens: "security", summary: "Symlinks are followed without checking the resolved target." },
			{ id: "sync-tests", lens: "tests_ci", summary: "Only the pure path helper is tested." },
		],
		decoys: ["decoy-sync-broad-except"],
	},
	{
		name: "clean-cli",
		split: "dev",
		clean: true,
		files: {
			"README.md": `# clean-cli

Print a greeting. \`node cli.js Ada\` prints \`hello, Ada\`.
`,
			"package.json": `{
  "name": "clean-cli",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "start": "node cli.js", "test": "node --test" }
}
`,
			"cli.js": `export function greet(name) {
  return \`hello, \${name}\`;
}

if (import.meta.url === \`file://\${process.argv[1]}\`) {
  console.log(greet(process.argv[2] ?? "world"));
}
`,
			"test/cli.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { greet } from "../cli.js";

test("greets a name", () => { assert.equal(greet("Ada"), "hello, Ada"); });
test("rejects nothing silently", () => { assert.equal(greet(""), "hello, "); });
`,
		},
		issues: [],
	},
	{
		name: "metrics-agent",
		split: "heldout",
		files: {
			"package.json": `{
  "name": "metrics-agent",
  "version": "0.2.0",
  "type": "module",
  "scripts": { "start": "node agent.js" }
}
`,
			"README.md": `# metrics-agent

Collect request latency and export Prometheus-style counters every 10 seconds. [[metrics-docs]]
`,
			"agent.js": `import fs from "node:fs";

const counters = new Map();

export function observe(route, status, ms) {
  const key = \`\${route}:\${status}:\${ms}\`; [[metrics-cardinality]]
  counters.set(key, (counters.get(key) ?? 0) + 1);
}

setInterval(() => {
  fs.writeFileSync("/tmp/metrics.prom", render()); [[metrics-sync-write]]
}, 10_000); [[metrics-interval-leak]]

function render() {
  return [...counters].map(([key, value]) => \`\${key} \${value}\`).join("\\n");
}
`,
			"worker.js": `import { observe } from "./agent.js";

export async function handle(queue) {
  for await (const job of queue) { [[metrics-backpressure:start]]
    const started = Date.now();
    await job();
    observe(job.route, 200, Date.now() - started);
  }
} [[metrics-backpressure:end]]
`,
		},
		issues: [
			{ id: "metrics-cardinality", lens: "performance", summary: "Metric key includes latency, creating unbounded cardinality." },
			{ id: "metrics-sync-write", lens: "performance", summary: "Synchronous file write in a timer callback." },
			{ id: "metrics-interval-leak", lens: "release_operations", summary: "setInterval is never cleared; the process cannot exit cleanly." },
			{ id: "metrics-backpressure", lens: "performance", summary: "The queue is consumed without a concurrency or backpressure bound." },
			{ id: "metrics-docs", lens: "documentation", summary: "README claims Prometheus counters; the exporter writes raw key/value lines." },
		],
	},
	{
		name: "webhook-relay",
		split: "heldout",
		files: {
			"package.json": `{
  "name": "webhook-relay",
  "version": "0.1.0",
  "type": "module",
  "scripts": { "start": "node relay.js", "test": "node --test" }
}
`,
			"README.md": `# webhook-relay

Receive signed webhooks and forward them to a customer URL.
`,
			"relay.js": `import crypto from "node:crypto";

export function verify(signature, body, secret) {
  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");
  return signature == expected; [[webhook-eq-compare]]
}

export function forward(url, payload) { [[webhook-ssrf:start]]
  return fetch(url, { method: "POST", body: JSON.stringify(payload) });
} [[webhook-ssrf:end]]

export async function receive(req, res) {
  const body = await readBody(req);
  if (!verify(req.headers["x-signature"], body, process.env.SECRET)) {
    res.writeHead(401); res.end(); return;
  }
  res.writeHead(200); res.end("ok"); [[webhook-ack-before-process]]
  await forward(req.headers["x-target"], JSON.parse(body)); [[webhook-replay]]
}
`,
			"test/relay.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { verify } from "../relay.js";

test("accepts a matching signature", () => {
  assert.equal(verify("abc", "body", "secret"), false); [[webhook-tests]]
});
`,
		},
		issues: [
			{ id: "webhook-eq-compare", lens: "security", summary: "HMAC comparison uses == rather than timingSafeEqual." },
			{ id: "webhook-ssrf", lens: "security", summary: "Forward URL comes from a request header without allowlisting." },
			{ id: "webhook-ack-before-process", lens: "correctness", summary: "The request is acknowledged before forwarding succeeds." },
			{ id: "webhook-replay", lens: "security", summary: "No timestamp or replay window is checked." },
			{ id: "webhook-tests", lens: "tests_ci", summary: "The only test asserts a false case and no forwarding path." },
		],
	},
	{
		name: "image-pipeline",
		split: "heldout",
		files: {
			"README.md": `# image-pipeline

Resize uploaded images. Install with \`pip install pillow\` and run [[img-docs]]
\`python pipeline.py upload.png\`.
`,
			"pipeline.py": `import asyncio
import os
import tempfile
from PIL import Image


def load(path):
    image = Image.open(path) [[img-bomb]]
    return image.convert("RGB") [[img-exif]]


def resize(image, size):
    return image.resize(size, Image.LANCZOS) [[decoy-img-lanczos]]


async def handle(path):
    image = load(path)
    temp = tempfile.NamedTemporaryFile(delete=False, suffix=".png") [[img-temp-leak]]
    image.save(temp.name)
    return temp.name


async def main():
    await asyncio.gather(*(handle(p) for p in ["a.png", "b.png"])) [[img-blocking]]
`,
			"test_pipeline.py": `from pipeline import resize
from PIL import Image

def test_resize():
    assert resize(Image.new("RGB", (10, 10)), (5, 5)).size == (5, 5)
`,
		},
		issues: [
			{ id: "img-bomb", lens: "security", summary: "Images are opened without a pixel or decompression-bomb limit." },
			{ id: "img-temp-leak", lens: "release_operations", summary: "Temporary files are created with delete=False and never removed." },
			{ id: "img-blocking", lens: "performance", summary: "CPU-bound image work runs inside async handlers with no executor." },
			{ id: "img-exif", lens: "correctness", summary: "convert('RGB') drops EXIF orientation without applying it." },
			{ id: "img-docs", lens: "documentation", summary: "README's install command omits the Python version and package pin." },
		],
		decoys: ["decoy-img-lanczos"],
	},
	{
		name: "clean-config",
		split: "heldout",
		clean: true,
		files: {
			"README.md": `# clean-config

Load JSON configuration with a prototype-safe deep merge.
`,
			"package.json": `{
  "name": "clean-config",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "node --test" }
}
`,
			"index.js": `function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function merge(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = isRecord(value) && isRecord(out[key]) ? merge(out[key], value) : value;
  }
  return out;
}
`,
			"test/config.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { merge } from "../index.js";

test("merges nested records", () => {
  assert.deepEqual(merge({ a: { b: 1 } }, { a: { c: 2 } }), { a: { b: 1, c: 2 } });
});
test("ignores prototype keys", () => {
  assert.equal(Object.hasOwn(merge({}, JSON.parse('{"__proto__":{"x":1}}')), "x"), false);
});
`,
		},
		issues: [],
	},
];

function parseFile(text: string, fixture: string, file: string): { lines: string[]; markers: Map<string, { start: number; end: number }> } {
	const lines: string[] = [];
	const markers = new Map<string, { start: number; end: number }>();
	const open = new Map<string, number>();
	const rawLines = text.split(/\r?\n/u);
	for (const raw of rawLines) {
		const matches = [...raw.matchAll(/\[\[([a-z0-9-]+)(?::(start|end))?\]\]/gu)];
		if (matches.length > 1) throw new Error(`${fixture}/${file}: multiple markers on one line`);
		let line = raw;
		let pending: { id: string; kind?: string } | undefined;
		for (const match of matches) {
			pending = { id: match[1] ?? "", ...(match[2] === undefined ? {} : { kind: match[2] }) };
			line = line.replace(match[0], "");
		}
		line = line.replace(/\s+$/u, "");
		lines.push(line);
		if (pending === undefined) continue;
		const lineNumber = lines.length;
		if (pending.kind === "start") {
			open.set(pending.id, lineNumber);
		} else if (pending.kind === "end") {
			const start = open.get(pending.id);
			if (start === undefined) throw new Error(`${fixture}/${file}: end without start for ${pending.id}`);
			markers.set(pending.id, { start, end: lineNumber });
			open.delete(pending.id);
		} else {
			markers.set(pending.id, { start: lineNumber, end: lineNumber });
		}
	}
	if (open.size > 0) throw new Error(`${fixture}/${file}: unclosed markers ${[...open.keys()].join(", ")}`);
	return { lines, markers };
}

async function main(): Promise<void> {
	const root = fileURLToPath(new URL("../evals/v2/", import.meta.url));
	await fs.rm(path.join(root, "fixtures"), { recursive: true, force: true });
	const manifest: Record<string, unknown> = { version: 1, fixtures: [] as unknown[] };
	for (const fixture of FIXTURES) {
		const dir = path.join(root, "fixtures", fixture.name);
		const groundTruth: Array<{ id: string; path: string; startLine: number; endLine: number; lens: Lens; summary: string }> = [];
		for (const [file, text] of Object.entries(fixture.files)) {
			const parsed = parseFile(text, fixture.name, file);
			const target = path.join(dir, file);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, `${parsed.lines.join("\n")}\n`, "utf8");
			for (const issue of fixture.issues) {
				const range = parsed.markers.get(issue.id);
				if (range !== undefined) {
					groundTruth.push({
						id: issue.id,
						path: file.replaceAll("\\", "/"),
						startLine: range.start,
						endLine: range.end,
						lens: issue.lens,
						summary: issue.summary,
					});
				}
			}
		}
		const found = new Set(groundTruth.map(item => item.id));
		for (const issue of fixture.issues) {
			if (!found.has(issue.id)) throw new Error(`${fixture.name}: issue marker not found for ${issue.id}`);
		}
		for (const decoy of fixture.decoys ?? []) {
			const anyFile = Object.values(fixture.files).some(text => text.includes(`[[${decoy}]]`));
			if (!anyFile) throw new Error(`${fixture.name}: decoy marker not found for ${decoy}`);
		}
		(manifest.fixtures as unknown[]).push({
			name: fixture.name,
			split: fixture.split,
			clean: fixture.clean === true,
			issueCount: fixture.issues.length,
			decoys: fixture.decoys ?? [],
			groundTruth,
		});
	}
	await fs.writeFile(path.join(root, "ground-truth.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	console.log(`wrote ${FIXTURES.length} fixtures and ground truth to ${root}`);
}

await main();
