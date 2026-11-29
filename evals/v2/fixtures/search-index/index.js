const _ = require("lodash");
const __ = require("underscore");

const docs = new Map();

function add(id, text) {
  docs.set(id, text);
}

function remove(id) {
  docs.delete(id);
}

function search(query, limit = 50) {
  const pattern = new RegExp(query, "i");
  const hits = [];
  for (const [id, text] of docs) {
    if (pattern.test(text)) hits.push({ id, text });
    if (hits.length >= limit) break;
  }
  return hits;
}

