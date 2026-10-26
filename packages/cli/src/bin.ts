#!/usr/bin/env node
import { main } from "./main.js";

main(process.argv.slice(2), {
  out: (s) => process.stdout.write(s + "\n"),
  err: (s) => process.stderr.write(s + "\n"),
  cwd: process.cwd(),
}).then(
  (code) => process.exit(code),
  () => process.exit(process.argv[2] === "hook" ? 0 : 1),
);
