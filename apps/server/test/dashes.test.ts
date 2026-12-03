import { describe, expect, it } from "vitest";
import { withoutEmDashes } from "../src/pipeline/dashes.ts";

describe("withoutEmDashes", () => {
  it("turns separators and leftover asides into a hyphen between spaces", () => {
    expect(withoutEmDashes("JVais — Full-Stack Developer")).toBe("JVais - Full-Stack Developer");
    expect(withoutEmDashes("Projet—Rôle")).toBe("Projet - Rôle");
    expect(withoutEmDashes("— premier point\n— second point")).toBe("- premier point\n- second point");
  });

  it("leaves en dashes, code and URLs alone", () => {
    expect(withoutEmDashes("Oct 2026 – present")).toBe("Oct 2026 – present");
    expect(withoutEmDashes("Voir `a — b` et https://ex.com/x—y — fin")).toBe(
      "Voir `a — b` et https://ex.com/x—y - fin",
    );
  });

  it("returns a text without em dash as it is", () => {
    const text = "Rien à changer ici.";
    expect(withoutEmDashes(text)).toBe(text);
  });
});
