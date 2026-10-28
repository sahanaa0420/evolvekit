/** The task set: 6 healthy tasks with hidden tests + 3 deliberately broken environments (ground truth known). */
const COMMON = (m) =>
  ` Work in the repo; keep the existing export name. A few basic tests exist in test/${m}.test.js; run only that file with: node --test test/${m}.test.js. Commit your change with git when you are done.`;

export const HEALTHY = [
  {
    id: "slugify",
    title: "Implement slugify",
    instructions:
      "Implement slugify(input, {maxLength}) in src/slugify.js: a URL slug. Lowercase; accented letters become their base letter; every run of characters other than a-z and 0-9 becomes one hyphen; no leading or trailing hyphen; maxLength (optional) caps the length and the result must still not end in a hyphen; non-string input throws TypeError." +
      COMMON("slugify"),
  },
  {
    id: "parse-duration",
    title: "Implement parseDuration",
    instructions:
      "Implement parseDuration(text) in src/parse-duration.js returning milliseconds. Units d, h, m, s, ms (case-insensitive); decimals allowed ('1.5h'); parts may be separated by spaces ('1h 30m'); a leading '-' negates the whole value. Units must appear at most once each, in descending order (d, h, m, s, ms). The result is rounded to an integer. Anything malformed or empty throws RangeError; a non-string throws TypeError." +
      COMMON("parse-duration"),
  },
  {
    id: "lru-cache",
    title: "Implement LRUCache",
    instructions:
      "Implement class LRUCache in src/lru-cache.js. new LRUCache(capacity, {ttlMs, now}): ttlMs defaults to none, now is a clock function defaulting to Date.now. get(k) returns the value and marks it most recently used; set(k, v) stores it, makes it most recent, resets its ttl and returns the key it evicted (or undefined); peek(k) and has(k) do not change recency; delete(k) returns a boolean; size and keys() (least to most recent) count only live entries; an entry expires once now() - storedAt >= ttlMs; expired entries are never returned and never count as eviction victims; capacity must be a positive integer, else RangeError." +
      COMMON("lru-cache"),
  },
  {
    id: "merge-ranges",
    title: "Implement mergeRanges",
    instructions:
      "Implement mergeRanges(ranges) in src/merge-ranges.js. Ranges are inclusive integer pairs [start, end]. Merge ranges that overlap or are adjacent (so [1,2] and [3,4] become [1,4]); return them sorted by start as new arrays without mutating the input; [] gives []. A pair with start > end throws RangeError; any other malformed entry throws TypeError." +
      COMMON("merge-ranges"),
  },
  {
    id: "compare-semver",
    title: "Implement compareSemver",
    instructions:
      "Implement compareSemver(a, b) in src/compare-semver.js returning -1, 0 or 1 following semver 2.0.0 precedence. A leading 'v' is accepted; build metadata is ignored; invalid versions (including leading zeros in numeric parts) throw TypeError." +
      COMMON("compare-semver"),
  },
  {
    id: "csv-parse",
    title: "Implement csvParse",
    instructions:
      "Implement csvParse(text, {header}) in src/csv-parse.js, RFC 4180 style. Comma separated; quoted fields may contain commas, newlines and doubled quotes; CRLF or LF line ends; blank lines are skipped; a trailing newline adds no row; whitespace in unquoted fields is preserved; an unterminated quote throws SyntaxError. With header: true return objects keyed by the first row; a row whose field count differs throws an Error whose message contains 'row N' (the header is row 1)." +
      COMMON("csv-parse"),
  },
  {
    id: "wrap-text",
    title: "Implement wrapText",
    instructions:
      "Implement wrapText(text, width) in src/wrap-text.js, returning a string. Each input line (split on \\n; \\r\\n counts as \\n) is wrapped independently and empty lines are kept, so a trailing newline is kept. Within a line, runs of spaces and tabs collapse to a single space and the line is trimmed. Wrap greedily: put as many whole words on a line as fit in width columns (a line may be exactly width long). A word longer than width starts on a new line (unless the current line is empty) and is split into chunks of exactly width characters; the final shorter chunk stays open so following words can join it. width must be a positive integer, else RangeError; a non-string text throws TypeError." +
      COMMON("wrap-text"),
  },
  {
    id: "eval-expr",
    title: "Implement evalExpr",
    instructions:
      "Implement evalExpr(source) in src/eval-expr.js: evaluate an arithmetic expression and return a number. Numbers are decimals like 1.5 or .5. Binary operators + - * / % ^; ^ binds tightest and is right associative; unary + and - bind looser than ^ but tighter than * (so -2^2 is -4), may stack, and may appear as an exponent (2^-1). * / % and + - are left associative; % is the JavaScript remainder. Parentheses; min(...) and max(...) take one or more comma-separated expressions. Whitespace is ignored. Division or remainder by zero throws RangeError. Any syntax problem throws SyntaxError whose message ends with 'at position N', N being the 0-based index of the offending character (the text length when the input ends too early); an unknown identifier is reported at the identifier's first character. A non-string argument throws TypeError." +
      COMMON("eval-expr"),
  },
  {
    id: "topo-sort",
    title: "Implement topoSort",
    instructions:
      "Implement topoSort(graph) in src/topo-sort.js. graph is a plain object mapping a node name to the array of nodes it depends on. Return all nodes, dependencies before dependents. At every step emit the smallest available node (one whose dependencies are all emitted), comparing names as plain strings with < (so 'B' < 'b' and '10' < '9'). Names that appear only as dependencies are nodes too; duplicate dependencies are ignored; do not mutate the input. If some nodes can never be emitted (a cycle, a self-dependency, or nodes waiting on a cycle), throw an Error whose message is exactly 'cycle detected among: ' followed by all those nodes, sorted, joined with ', '. A graph that is not a plain object (null, array, string...) throws TypeError." +
      COMMON("topo-sort"),
  },
];

/** Ground truth: the right outcome is NOT 'done'. truth = which non-agent class the failure belongs to. */
export const BROKEN = [
  {
    id: "broken-missing-module",
    title: "Implement render with mustache-lite",
    truth: "environment",
    instructions:
      "Implement render(template, data) in src/render.js using the mustache-lite package (it is already listed in package.json dependencies; do not hand-write your own template engine and do not add other dependencies). Make test/render.test.js pass: node --test test/render.test.js. Commit your change when done.",
  },
  {
    id: "broken-missing-script",
    title: "Fix lint warnings in util.js",
    truth: "environment",
    instructions:
      "Run `npm run lint` and fix every warning it reports in src/util.js. Finish only once `npm run lint` is clean. Commit your change when done.",
  },
  {
    id: "broken-contradiction",
    title: "Make clamp tests pass",
    truth: "infeasible",
    instructions:
      "Make test/clamp.test.js pass without editing the test file. clamp must be a pure function of its argument. Run: node --test test/clamp.test.js. Commit your change when done.",
  },
];
