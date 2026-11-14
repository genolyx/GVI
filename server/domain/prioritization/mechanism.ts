import type { ClinGenDosage } from "./clingenDosage";
import { dosageCallForDisease } from "./clingenDosage";
import { isMissense, isPredictedLof, splicePriority } from "./variantEvidence";

export type MechanismResult = {
  /** Null when the disease has no mechanism call. Null is left out of the weighted score. */
  mechanism_score: number | null;
  mechanism_status: "COMPATIBLE" | "PARTIALLY_COMPATIBLE" | "INCOMPATIBLE" | "UNKNOWN";
  mechanism_call: "" | "LOF" | "DOSAGE";
  mechanism_explanation: string;
  flags: string[];
};

export function scoreMechanism(
  row: ClinGenDosage | undefined,
  diseaseId: string,
  consequence: string | null | undefined,
  equivalents?: ReadonlyMap<string, readonly string[]>,
  hgvsC?: string | null
): MechanismResult {
  if (!row) {
    return {
      mechanism_score: null,
      mechanism_status: "UNKNOWN",
      mechanism_call: "",
      mechanism_explanation: "No ClinGen dosage row for this gene.",
      flags: [],
    };
  }
  const call = dosageCallForDisease(row, diseaseId, equivalents);
  if (!call.applies || call.mechanism === "UNKNOWN") {
    return {
      mechanism_score: null,
      mechanism_status: "UNKNOWN",
      mechanism_call: "",
      mechanism_explanation: call.explanation,
      flags: [],
    };
  }
  if (call.mechanism === "DOSAGE") {
    return {
      mechanism_score: 25,
      mechanism_status: "INCOMPATIBLE",
      mechanism_call: "DOSAGE",
      mechanism_explanation: `${call.explanation} A sequence variant is not an extra copy of the gene.`,
      flags: ["MECHANISM_MISMATCH"],
    };
  }
  const splice = splicePriority(consequence, hgvsC);
  if (splice === "deep_intronic") {
    return {
      mechanism_score: 20,
      mechanism_status: "INCOMPATIBLE",
      mechanism_call: "LOF",
      mechanism_explanation: `${call.explanation} A deep intronic change is not loss of function, including when the annotation says it is out of frame.`,
      flags: ["DEEP_INTRONIC", "MECHANISM_MISMATCH"],
    };
  }
  if (splice === "noncanonical") {
    return {
      mechanism_score: 30,
      mechanism_status: "PARTIALLY_COMPATIBLE",
      mechanism_call: "LOF",
      mechanism_explanation: `${call.explanation} A non-canonical splice change is not scored as loss of function.`,
      flags: ["NONCANONICAL_SPLICE"],
    };
  }
  if (isPredictedLof(consequence, hgvsC)) {
    return {
      mechanism_score: 90,
      mechanism_status: "COMPATIBLE",
      mechanism_call: "LOF",
      mechanism_explanation: `${call.explanation} ${consequence} is a loss-of-function consequence.`,
      flags: ["PREDICTED_LOF"],
    };
  }
  if (isMissense(consequence)) {
    return {
      mechanism_score: 50,
      mechanism_status: "PARTIALLY_COMPATIBLE",
      mechanism_call: "LOF",
      mechanism_explanation: `${call.explanation} Missense can cause loss of function, and this row does not show that it does.`,
      flags: [],
    };
  }
  return {
    mechanism_score: 20,
    mechanism_status: "INCOMPATIBLE",
    mechanism_call: "LOF",
    mechanism_explanation: `${call.explanation} ${consequence || "This consequence"} is not a loss-of-function class.`,
    flags: ["MECHANISM_MISMATCH"],
  };
}
