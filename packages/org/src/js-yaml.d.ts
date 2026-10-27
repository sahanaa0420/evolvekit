declare module "js-yaml" {
  export function load(input: string, options?: { schema?: unknown; filename?: string }): unknown;
  export function dump(input: unknown, options?: { lineWidth?: number; noRefs?: boolean; sortKeys?: boolean }): string;
  export const JSON_SCHEMA: unknown;
  const yaml: { load: typeof load; dump: typeof dump; JSON_SCHEMA: unknown };
  export default yaml;
}
