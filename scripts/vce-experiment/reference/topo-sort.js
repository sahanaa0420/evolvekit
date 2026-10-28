export function topoSort(graph) {
  if (graph === null || typeof graph !== "object" || Array.isArray(graph)) throw new TypeError("graph");
  const deps = new Map();
  for (const [k, list] of Object.entries(graph)) {
    if (!deps.has(k)) deps.set(k, new Set());
    for (const d of list) { deps.get(k).add(d); if (!deps.has(d)) deps.set(d, new Set()); }
  }
  const done = new Set();
  const out = [];
  for (;;) {
    const avail = [...deps.keys()].filter((k) => !done.has(k) && [...deps.get(k)].every((d) => done.has(d))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (!avail.length) break;
    done.add(avail[0]);
    out.push(avail[0]);
  }
  if (out.length < deps.size) {
    const rest = [...deps.keys()].filter((k) => !done.has(k)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    throw new Error("cycle detected among: " + rest.join(", "));
  }
  return out;
}
