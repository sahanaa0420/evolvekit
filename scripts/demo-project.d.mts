export function makeProject(o: { ops: string[]; withGuardFiles?: boolean }): Record<string, string>;
export function write(dir: string, files: Record<string, string>): void;
export const VERIFY_OP: (op: string, a: number | string, b: number | string, expected: number | string) => string;
