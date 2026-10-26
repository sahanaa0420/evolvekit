import { describe, expect, it } from "vitest";
import {
  Lesson,
  PRECEDENCE,
  SCHEMA_VERSION,
  comparePrecedence,
  decayedConfidence,
  isCompatibleSchemaVersion,
} from "./index.js";

const now = "2026-10-27T00:00:00.000Z";
export const validLesson = {
  schemaVersion: SCHEMA_VERSION,
  kind: "lesson",
  id: "les_abc123",
  fingerprint: "0123456789abcdef",
  title: "Use pnpm",
  body: "npm fails on workspace: protocol",
  scope: { level: "project" },
  provenance: { source: "human", generator: "test", evidence: ["evt_1"], createdAt: now },
  confidence: 0.6,
  validation: { status: "candidate" },
  decay: { halfLifeDays: 30, lastReinforcedAt: now, reinforcements: 0 },
};

describe("protocol", () => {
  it("accepts a valid lesson and applies defaults", () => {
    const l = Lesson.parse(validLesson);
    expect(l.tier).toBe("learned");
    expect(l.trust).toBe("untrusted");
    expect(l.privacy).toBe("private");
  });
  it("rejects lessons without evidence, bad confidence or wrong version", () => {
    expect(Lesson.safeParse({ ...validLesson, provenance: { ...validLesson.provenance, evidence: [] } }).success).toBe(
      false,
    );
    expect(Lesson.safeParse({ ...validLesson, confidence: 1.5 }).success).toBe(false);
    expect(Lesson.safeParse({ ...validLesson, schemaVersion: "9.0" }).success).toBe(false);
  });
  it("orders precedence human > repo-policy > validated-skill > learned > general", () => {
    expect(PRECEDENCE[0]).toBe("human");
    expect(comparePrecedence("human", "learned")).toBeLessThan(0);
    expect(comparePrecedence("general", "validated-skill")).toBeGreaterThan(0);
  });
  it("halves confidence after one half-life", () => {
    const l = Lesson.parse(validLesson);
    expect(decayedConfidence(l, new Date("2026-11-26T00:00:00.000Z"))).toBeCloseTo(0.3, 5);
    expect(decayedConfidence(l, new Date(now))).toBeCloseTo(0.6, 5);
  });
  it("checks schema compatibility numerically", () => {
    expect(isCompatibleSchemaVersion("0.1")).toBe(true);
    expect(isCompatibleSchemaVersion("0.0")).toBe(true);
    expect(isCompatibleSchemaVersion("0.10")).toBe(false);
    expect(isCompatibleSchemaVersion("1.0")).toBe(false);
    expect(isCompatibleSchemaVersion("x")).toBe(false);
  });
});
