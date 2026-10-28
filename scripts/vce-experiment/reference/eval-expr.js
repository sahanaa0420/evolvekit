export function evalExpr(source) {
  if (typeof source !== "string") throw new TypeError("source");
  let i = 0;
  const s = source;
  const err = (p) => new SyntaxError(`Unexpected token at position ${p}`);
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const peek = () => { ws(); return s[i]; };
  function expr() {
    let v = term();
    for (;;) {
      const c = peek();
      if (c === "+") { i++; v += term(); } else if (c === "-") { i++; v -= term(); } else return v;
    }
  }
  function term() {
    let v = unary();
    for (;;) {
      const c = peek();
      if (c === "*" || c === "/" || c === "%") {
        i++;
        const r = unary();
        if (c === "*") v *= r;
        else { if (r === 0) throw new RangeError("division by zero"); v = c === "/" ? v / r : v % r; }
      } else return v;
    }
  }
  function unary() {
    const c = peek();
    if (c === "-") { i++; return -unary(); }
    if (c === "+") { i++; return unary(); }
    return power();
  }
  function power() {
    const b = primary();
    if (peek() === "^") { i++; return Math.pow(b, unary()); }
    return b;
  }
  function primary() {
    const c = peek();
    if (c === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") throw err(i);
      i++;
      return v;
    }
    const m = /^(\d+(\.\d+)?|\.\d+)/.exec(s.slice(i));
    if (m) { i += m[0].length; return parseFloat(m[0]); }
    const id = /^[a-z]+/.exec(s.slice(i));
    if (id && (id[0] === "min" || id[0] === "max")) {
      const start = i;
      i += id[0].length;
      if (peek() !== "(") throw err(i);
      i++;
      const args = [expr()];
      while (peek() === ",") { i++; args.push(expr()); }
      if (peek() !== ")") throw err(i);
      i++;
      void start;
      return Math[id[0]](...args);
    }
    throw err(i);
  }
  const v = expr();
  ws();
  if (i < s.length) throw err(i);
  return v;
}
