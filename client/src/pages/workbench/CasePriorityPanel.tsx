import { trpc } from "@/lib/trpc";
import { Loader2 } from "lucide-react";
import { useState } from "react";

export function CasePriorityPanel({
  organizationId,
  caseId,
}: {
  organizationId: number;
  caseId: number;
}) {
  const [openRank, setOpenRank] = useState<number | null>(null);
  const priority = trpc.cases.priority.useQuery({ organizationId, caseId });

  if (priority.isLoading) {
    return (
      <div className="flex items-center gap-2 px-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Ranking gene–disease hypotheses from the variants stored on this case.
      </div>
    );
  }
  if (priority.error) {
    return (
      <p className="px-2 py-6 text-sm text-destructive">{priority.error.message}</p>
    );
  }
  const data = priority.data;
  if (!data) return null;
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-muted-foreground">{data.disclaimer}</p>
      <p className="text-xs leading-5 text-muted-foreground">
        Ranked from the variants stored after the last run. Open this tab again after a rerun finishes to see the new order.
        {data.patientHpoIds.length
          ? ` Patient terms: ${data.patientHpoIds.join(", ")}.`
          : ""}
        {` Algorithm ${data.algorithmVersion}. Showing ${data.shown.toLocaleString()} of ${data.total.toLocaleString()}.`}
      </p>
      {data.warnings.map(warning => (
        <p key={warning} className="text-xs leading-5 text-amber-800 dark:text-amber-200">
          {warning}
        </p>
      ))}
      {data.hypotheses.length === 0 ? (
        <p className="px-2 py-6 text-sm text-muted-foreground">
          No gene hypotheses yet. Run the case so filtered variants are stored, then open this tab.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead className="border-b bg-muted/40 text-[10px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Rank</th>
                <th className="px-3 py-2">Gene</th>
                <th className="px-3 py-2">Disease</th>
                <th className="px-3 py-2">Score</th>
                <th className="px-3 py-2">Phenotype</th>
                <th className="px-3 py-2">Evidence</th>
                <th className="px-3 py-2">Inheritance</th>
                <th className="px-3 py-2">Mechanism</th>
                <th className="px-3 py-2">Flags</th>
              </tr>
            </thead>
            <tbody>
              {data.hypotheses.map(row => {
                const open = openRank === row.rank;
                const variants = row.candidate_genotype.variants
                  .map(variant => variant.hgvs_c || variant.hgvs_p || variant.consequence)
                  .filter(Boolean)
                  .slice(0, 4)
                  .join(", ");
                return (
                  <tr key={`${row.rank}-${row.gene}-${row.disease_id}`} className="border-b align-top">
                    <td className="px-3 py-2 font-medium">{row.rank}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        onClick={() => setOpenRank(open ? null : row.rank)}
                      >
                        {row.gene}
                      </button>
                      <p className="mt-1 max-w-[220px] text-[11px] text-muted-foreground">{variants}</p>
                      {open ? (
                        <div className="mt-2 max-w-md space-y-1 text-[11px] leading-4 text-muted-foreground">
                          <p>{row.explanation.phenotype}</p>
                          <p>{row.explanation.variant}</p>
                          <p>{row.explanation.inheritance}</p>
                          <p>{row.explanation.mechanism}</p>
                          <p>{row.explanation.gene_disease_validity}</p>
                        </div>
                      ) : null}
                    </td>
                    <td
                      className="max-w-[16rem] px-3 py-2"
                      title={row.disease !== row.disease_id ? row.disease_id : undefined}
                    >
                      {row.disease || "—"}
                    </td>
                    <td className="px-3 py-2 font-semibold">{row.scores.overall_priority}</td>
                    <td className="px-3 py-2">{row.scores.phenotype}</td>
                    <td className="px-3 py-2">{row.scores.variant_evidence}</td>
                    <td className="px-3 py-2">
                      {row.scores.inheritance}
                      <span className="mt-1 block text-[11px] text-muted-foreground">{row.inheritance}</span>
                    </td>
                    <td className="px-3 py-2">
                      {row.mechanism_call
                        ? `${row.mechanism_call} ${row.scores.mechanism ?? ""}`.trim()
                        : "—"}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-muted-foreground">{row.flags.join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
