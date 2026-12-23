"use client";

import { Button } from "@/components/ui/button";
import { FileDown } from "@/components/ui/icons";
import { getToast } from "@/components/ui/lazy-toaster";
import { loadLinkParser } from "@/hooks/use-link-anatomy";
import { downloadTextFile } from "@/lib/client/export";
import {
  historyToJson,
  resultsToCsv,
  resultsToJson,
} from "@/lib/client/export-formats";
import type { AnalysisResult } from "@/lib/domain/types";

type ExportProps = {
  results: AnalysisResult[];
  label: string;
} & (
  | { source: "batch" }
  | {
      source: "history" | "filtered history";
      exportingJson: boolean;
      onExportingJsonChange: (pending: boolean) => void;
    }
);

/** Save exactly the set named at the time of the click, even if another
 * batch row finishes or the history filter changes while CSV loads. */
export function ResultExports(props: ExportProps) {
  const { results, source, label } = props;
  const exportingJson = source !== "batch" && props.exportingJson;
  const save = async (type: "csv" | "json") => {
    const name = `${source === "batch" ? "batch" : "scan-history"}.${type}`;
    if (type === "csv") {
      const parser = await loadLinkParser();
      downloadTextFile(name, resultsToCsv(results, parser));
    } else if (source === "batch") {
      downloadTextFile(name, resultsToJson(results), "application/json");
    } else {
      if (exportingJson) return;
      props.onExportingJsonChange(true);
      try {
        downloadTextFile(
          name,
          await historyToJson(results),
          "application/json",
        );
      } catch {
        void getToast().then((toast) =>
          toast.error("Couldn't export history. Try again."),
        );
      } finally {
        props.onExportingJsonChange(false);
      }
    }
    // A history export can be followed immediately by a page change.
    // Don't speak over the list's new range as the download completes.
    if (source === "batch") (await getToast()).success(`Downloaded ${name}`);
  };

  return (
    <div className="sx-exports mt-2 flex flex-wrap items-center gap-x-2">
      <span className="text-meta text-[var(--sx-text-muted)]">{label}</span>
      <div className="flex flex-wrap">
        {(["csv", "json"] as const).map((type) => (
          <Button
            key={type}
            type="button"
            size="sm"
            aria-label={`Export ${source} ${type.toUpperCase()}`}
            onClick={() => void save(type)}
            aria-disabled={(type === "json" && exportingJson) || undefined}
            aria-busy={(type === "json" && exportingJson) || undefined}
          >
            <FileDown /> {type.toUpperCase()}
          </Button>
        ))}
      </div>
    </div>
  );
}
