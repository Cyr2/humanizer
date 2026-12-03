import { describe, expect, it } from "vitest";
import { detectLanguage } from "../src/pipeline/language.ts";

describe("detectLanguage", () => {
  it("tells French from English, CVs made of fragments included", () => {
    expect(detectLanguage("Les élèves associent la force et l'équilibre pendant la séance de marche.")).toBe("fr");
    expect(
      detectLanguage(
        "Senior Product Designer — Acme Corp\n2021 – 2023\nLed the redesign of the mobile app with a team of five\nBuilt a design system used by the whole company\nSkills: Figma, research, prototyping",
      ),
    ).toBe("en");
  });

  it("refuses another language", () => {
    expect(
      detectLanguage("El equipo trabajó durante tres meses en el proyecto, pero los resultados no están claros."),
    ).toBeUndefined();
    expect(
      detectLanguage("Das Projekt ist nicht fertig und die Ergebnisse sind auch nicht klar, aber ich bin froh."),
    ).toBe(undefined);
  });

  it("takes a very short text in French or English rather than refuse it", () => {
    expect(detectLanguage("Titre du rapport")).toBe("fr");
    expect(detectLanguage("Thanks for the update")).toBe("en");
  });
});
