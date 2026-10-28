const MS = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 };
const ORDER = ["d", "h", "m", "s", "ms"];
export function parseDuration(text) {
  if (typeof text !== "string") throw new TypeError("text must be a string");
  let s = text.trim().toLowerCase();
  if (!s) throw new RangeError("empty");
  let sign = 1;
  if (s.startsWith("-")) { sign = -1; s = s.slice(1).trim(); }
  const re = /(\d+(?:\.\d+)?)\s*(ms|d|h|m|s)\s*/y;
  let total = 0, last = -1, pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m) throw new RangeError("bad duration");
    const i = ORDER.indexOf(m[2]);
    if (i <= last) throw new RangeError("order");
    last = i;
    total += parseFloat(m[1]) * MS[m[2]];
    pos = re.lastIndex;
  }
  if (last < 0) throw new RangeError("empty");
  return sign * Math.round(total);
}
