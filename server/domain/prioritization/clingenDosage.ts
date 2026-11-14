/**
 * ClinGen dosage curation is the mechanism source already on disk.
 *
 * Haploinsufficiency score 3 is sufficient evidence that loss of one copy is
 * pathogenic for the disease id in that row. Score 30 is the autosomal
 * recessive dosage phenotype. Triplosensitivity score 3 is extra-copy dosage.
 * The score belongs to the disease ClinGen named. Another disease of the same
 * gene does not inherit it.
 */

export type DosageMechanism = "LOF" | "DOSAGE" | "UNKNOWN";

export type ClinGenDosage = {
  gene: string;
  hiScore: number | null;
  hiDescription: string;
  hiDiseaseId: string;
  tsScore: number | null;
  tsDescription: string;
  tsDiseaseId: string;
  evaluated: string;
};

export type DosageCall = {
  mechanism: DosageMechanism;
  /** True when this hypothesis is the disease ClinGen scored, or ClinGen named no disease. */
  applies: boolean;
  explanation: string;
};

const HEADER_MARK = "Gene Symbol";

function score(raw: string): number | null {
  const token = raw.trim().split(/\s+/)[0] || "";
  if (!token || token.toUpperCase() === "N/A") return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

function diseaseId(raw: string): string {
  return raw.trim().toUpperCase();
}

export function indexClinGenDosage(text: string): Map<string, ClinGenDosage> {
  const lines = text.split("\n");
  const headerLine = lines.find(line => line.includes(HEADER_MARK) && line.includes("Haploinsufficiency Score"));
  const rows = new Map<string, ClinGenDosage>();
  if (!headerLine) return rows;
  const header = headerLine.replace(/^#/, "").split("\t").map(cell => cell.trim());
  const at = (name: string) => header.indexOf(name);
  const col = {
    gene: at("Gene Symbol"),
    hiScore: at("Haploinsufficiency Score"),
    hiDescription: at("Haploinsufficiency Description"),
    tsScore: at("Triplosensitivity Score"),
    tsDescription: at("Triplosensitivity Description"),
    evaluated: at("Date Last Evaluated"),
    hiDisease: at("Haploinsufficiency Disease ID"),
    tsDisease: at("Triplosensitivity Disease ID"),
  };
  if (col.gene < 0 || col.hiScore < 0) return rows;
  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    const cells = line.split("\t");
    const gene = (cells[col.gene] || "").trim().toUpperCase();
    if (!gene) continue;
    rows.set(gene, {
      gene,
      hiScore: score(cells[col.hiScore] || ""),
      hiDescription: (cells[col.hiDescription] || "").trim(),
      hiDiseaseId: diseaseId(cells[col.hiDisease] || ""),
      tsScore: score(cells[col.tsScore] || ""),
      tsDescription: (cells[col.tsDescription] || "").trim(),
      tsDiseaseId: diseaseId(cells[col.tsDisease] || ""),
      evaluated: (cells[col.evaluated] || "").trim(),
    });
  }
  return rows;
}

function hiMechanism(row: ClinGenDosage): DosageMechanism {
  if (row.hiScore === 3 || row.hiScore === 30) return "LOF";
  return "UNKNOWN";
}

function tsMechanism(row: ClinGenDosage): DosageMechanism {
  if (row.tsScore === 3) return "DOSAGE";
  return "UNKNOWN";
}

function hiSentence(row: ClinGenDosage): string {
  const named = row.hiDiseaseId || "no disease id";
  if (row.hiScore === 3) {
    return `ClinGen haploinsufficiency score 3 is LOF for ${named}.`;
  }
  if (row.hiScore === 30) {
    return `ClinGen haploinsufficiency score 30 is recessive loss of function for ${named}.`;
  }
  if (row.hiScore === 40) {
    return "ClinGen haploinsufficiency score 40: dosage sensitivity unlikely.";
  }
  if (row.hiScore === 1 || row.hiScore === 2) {
    return `ClinGen haploinsufficiency score ${row.hiScore} is not sufficient evidence of a mechanism.`;
  }
  return "ClinGen has no haploinsufficiency mechanism for this gene.";
}

function sameDisease(
  left: string,
  right: string,
  equivalents?: ReadonlyMap<string, readonly string[]>
): boolean {
  if (!left || !right) return false;
  if (left === right) return true;
  if (!equivalents) return false;
  if ((equivalents.get(left) || []).includes(right)) return true;
  return (equivalents.get(right) || []).includes(left);
}

/**
 * Mechanism for one gene-disease hypothesis.
 *
 * Score 3 and score 30 set LOF only for the haploinsufficiency disease.
 * Triplosensitivity score 3 sets DOSAGE only for the triplosensitivity disease.
 * An OMIM or ORPHA id counts as that disease when the Mondo crosswalk links
 * them. A different disease of the same gene stays UNKNOWN. Score 1, 2, and
 * 40 do not assign a mechanism.
 */
export function dosageCallForDisease(
  row: ClinGenDosage,
  diseaseIdRaw: string,
  equivalents?: ReadonlyMap<string, readonly string[]>
): DosageCall {
  const asked = diseaseId(diseaseIdRaw);
  const hi = hiMechanism(row);
  const ts = tsMechanism(row);
  const hiNamed = row.hiDiseaseId;
  const tsNamed = row.tsDiseaseId;
  const hiMatch = Boolean(asked && hiNamed && sameDisease(asked, hiNamed, equivalents));
  const tsMatch = Boolean(asked && tsNamed && sameDisease(asked, tsNamed, equivalents));

  if (hiMatch && hi !== "UNKNOWN") {
    return { mechanism: hi, applies: true, explanation: hiSentence(row) };
  }
  if (tsMatch && ts === "DOSAGE") {
    return {
      mechanism: "DOSAGE",
      applies: true,
      explanation: `ClinGen triplosensitivity score 3 is dosage for ${tsNamed}.`,
    };
  }
  if (!asked && !hiNamed && hi !== "UNKNOWN") {
    return { mechanism: hi, applies: true, explanation: hiSentence(row) };
  }
  if (!asked && !tsNamed && ts === "DOSAGE" && hi === "UNKNOWN") {
    return {
      mechanism: "DOSAGE",
      applies: true,
      explanation: "ClinGen triplosensitivity score 3 is dosage. No disease id was given.",
    };
  }
  if (asked && !hiMatch && !tsMatch) {
    return {
      mechanism: "UNKNOWN",
      applies: false,
      explanation: `${hiSentence(row)} It is not applied to ${asked}.`,
    };
  }
  if (row.hiScore === 40 && (!asked || hiMatch)) {
    return { mechanism: "UNKNOWN", applies: false, explanation: hiSentence(row) };
  }
  return {
    mechanism: "UNKNOWN",
    applies: false,
    explanation: hiSentence(row),
  };
}
