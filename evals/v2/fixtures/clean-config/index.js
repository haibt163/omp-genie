function isRecord(value) {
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

