export function wrapText(text, width) {
  if (typeof text !== "string") throw new TypeError("text");
  if (!Number.isInteger(width) || width < 1) throw new RangeError("width");
  const out = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const words = line.split(/[ \t]+/).filter(Boolean);
    const lines = [];
    let cur = "";
    for (let w of words) {
      if (w.length > width) {
        if (cur) { lines.push(cur); cur = ""; }
        while (w.length > width) { lines.push(w.slice(0, width)); w = w.slice(width); }
        cur = w;
        continue;
      }
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= width) cur += " " + w;
      else { lines.push(cur); cur = w; }
    }
    if (cur || !lines.length) lines.push(cur);
    out.push(...lines);
  }
  return out.join("\n");
}
