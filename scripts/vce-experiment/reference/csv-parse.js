export function csvParse(text, { header = false } = {}) {
  const rows = [];
  let row = [], field = "", q = false, i = 0, any = false;
  const push = () => { row.push(field); field = ""; };
  const end = () => { push(); if (!(row.length === 1 && row[0] === "" && !any)) rows.push(row); row = []; any = false; };
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { q = true; any = true; i++; }
    else if (ch === ",") { any = true; push(); i++; }
    else if (ch === "\r" && text[i + 1] === "\n") { end(); i += 2; }
    else if (ch === "\n") { end(); i++; }
    else { field += ch; any = true; i++; }
  }
  if (q) throw new SyntaxError("unterminated quote");
  if (field !== "" || row.length || any) end();
  if (!header) return rows;
  const [h, ...rest] = rows;
  if (!h) return [];
  return rest.map((r, k) => {
    if (r.length !== h.length) throw new Error(`row ${k + 2} has ${r.length} fields, expected ${h.length}`);
    return Object.fromEntries(h.map((name, j) => [name, r[j]]));
  });
}
