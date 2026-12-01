import { describe, expect, it } from "vitest";
import { changeOf } from "../src/process.ts";

describe("changeOf", () => {
  it("shows a rewritten phrase as one removed block then one added block", () => {
    const { parts } = changeOf(
      "Licence en Sciences des Techniques et Activité Physique et Sportives",
      "Licence en Sciences et Techniques des Activités Physiques et Sportives",
      "Intitulé corrigé",
    );
    expect(parts).toEqual([
      { kind: "same", text: "Licence en Sciences " },
      { kind: "removed", text: "des Techniques et Activité Physique" },
      { kind: "added", text: "et Techniques des Activités Physiques" },
      { kind: "same", text: " et Sportives" },
    ]);
  });

  it("folds long unchanged text around the change", () => {
    const long =
      "Une phrase qui ne change pas du tout et qui dure longtemps, vraiment très longtemps, encore et encore, puis encore un peu plus pour dépasser la limite.";
    const { parts } = changeOf(`${long} Il a fait faute. ${long}`, `${long} Il a fait juste. ${long}`, "Faute");
    expect(parts[0]?.text.startsWith("…")).toBe(true);
    expect(parts.at(-1)?.text.endsWith("…")).toBe(true);
    expect(parts.filter((p) => p.kind !== "same")).toEqual([
      { kind: "removed", text: "faute" },
      { kind: "added", text: "juste" },
    ]);
  });
});
