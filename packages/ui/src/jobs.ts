import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { redactText } from "./redact.js";

export interface Job {
  id: string;
  projectId: string;
  action: string;
  /** Human-readable command line (display only). */
  command: string;
  status: "running" | "done" | "failed";
  exitCode: number | null;
  startedAt: string;
  endedAt?: string;
  output: string;
}

const MAX_OUTPUT = 200_000;

export class JobRunner {
  private jobs = new Map<string, Job>();
  private waiters = new Map<string, Promise<Job>>();
  constructor(
    private readonly cliPath: string,
    private readonly onFinish?: (job: Job, root: string) => void,
  ) {}

  /** Runs `evolve <args>` in `cwd`. Arguments are an argv array (never a shell string). */
  start(projectId: string, action: string, cwd: string, args: string[]): Job {
    const job: Job = {
      id: "job_" + randomBytes(5).toString("hex"),
      projectId,
      action,
      command: "evolve " + args.join(" "),
      status: "running",
      exitCode: null,
      startedAt: new Date().toISOString(),
      output: "",
    };
    this.jobs.set(job.id, job);
    const append = (b: Buffer) => {
      if (job.output.length < MAX_OUTPUT) job.output += redactText(b.toString("utf8"));
    };
    const done = new Promise<Job>((resolveDone) => {
      const finish = (code: number | null, extra?: string) => {
        if (extra) job.output += extra;
        job.exitCode = code;
        job.status = code === 0 ? "done" : "failed";
        job.endedAt = new Date().toISOString();
        this.onFinish?.(job, cwd);
        resolveDone(job);
      };
      try {
        const child = spawn(process.execPath, [this.cliPath, ...args], {
          cwd,
          env: { ...process.env, NO_COLOR: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.on("error", (e) => finish(127, `\n${e.message}\n`));
        child.on("close", (code) => finish(code ?? 1));
      } catch (e) {
        finish(127, `\n${(e as Error).message}\n`);
      }
    });
    this.waiters.set(job.id, done);
    return job;
  }

  wait(id: string): Promise<Job> | undefined {
    return this.waiters.get(id);
  }
  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }
  list(projectId?: string): Job[] {
    return [...this.jobs.values()].filter((j) => !projectId || j.projectId === projectId).reverse();
  }
}
