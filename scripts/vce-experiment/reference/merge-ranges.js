export function mergeRanges(ranges) {
  if (!Array.isArray(ranges)) throw new TypeError("ranges");
  const rs = ranges.map((r) => {
    if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1])) throw new TypeError("range");
    if (r[0] > r[1]) throw new RangeError("start > end");
    return [r[0], r[1]];
  }).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of rs) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}
