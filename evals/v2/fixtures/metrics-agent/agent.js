import fs from "node:fs";

const counters = new Map();

export function observe(route, status, ms) {
  const key = `${route}:${status}:${ms}`;
  counters.set(key, (counters.get(key) ?? 0) + 1);
}

setInterval(() => {
  fs.writeFileSync("/tmp/metrics.prom", render());
}, 10_000);

function render() {
  return [...counters].map(([key, value]) => `${key} ${value}`).join("\n");
}

