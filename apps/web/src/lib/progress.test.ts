import { describe, expect, it } from "vitest";
import { ease, overall, within } from "./progress.ts";

const run = (from: number, target: number, ms: number) => {
  let shown = from;
  for (let t = 0; t < ms; t += 16) shown = ease(shown, target, "reecriture", 16);
  return shown;
};

describe("ease", () => {
  it("catches up with the target within a couple of seconds", () => {
    expect(run(0.05, 0.3, 2500)).toBeGreaterThan(0.299);
  });

  it("keeps moving after the target, but never past the step's end", () => {
    expect(run(0.3, 0.3, 2000)).toBeGreaterThan(0.3);
    expect(run(0.5, 0.54, 600_000)).toBeLessThan(overall("reecriture", 1));
  });

  it("never goes back", () => {
    expect(ease(0.4, 0.2, "reecriture", 16)).toBe(0.4);
  });
});

describe("within", () => {
  it("maps an overall value into its step", () => {
    expect(within("relecture", overall("relecture", 0.5))).toBeCloseTo(0.5);
    expect(within("relecture", 0.1)).toBe(0);
  });
});
