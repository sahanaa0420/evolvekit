export function slugify(input, options = {}) {
  if (typeof input !== "string") throw new TypeError("input must be a string");
  let s = input.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const m = options.maxLength;
  if (typeof m === "number") s = s.slice(0, m).replace(/-+$/g, "");
  return s;
}
