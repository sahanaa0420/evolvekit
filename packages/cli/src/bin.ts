#!/usr/bin/env node
import { main } from "./main.js";

main(process.argv.slice(2), {
  out: (s) => process.stdout.write(s + "\n"),
  err: (s) => process.stderr.write(s + "\n"),
  cwd: process.cwd(),
}).then(
  (code) => process.exit(code),
  // A crashing policy guard must BLOCK (exit 2); only recording hooks fail open.
  () => process.exit(process.argv[2] === "hook" ? 0 : process.argv[2] === "org" && process.argv[3] === "guard" ? 2 : 1),
);
