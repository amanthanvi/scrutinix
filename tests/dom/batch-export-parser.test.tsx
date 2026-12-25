import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { BatchTable } from "@/components/scrutinix/batch-table";
import { downloadTextFile } from "@/lib/client/export";

import {
  LOOK_ALIKE_URL,
  storedResult,
} from "@/tests/dom/helpers/parser-states";

vi.mock("@/lib/client/export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/export")>()),
  downloadTextFile: vi.fn(),
}));

it("exports the batch's rows, waiting for the parser to name the look-alike", async () => {
  const result = storedResult("safe", LOOK_ALIKE_URL);
  render(
    <BatchTable
      items={[{ index: 0, url: result.url, result }]}
      isStreaming={false}
      results={[result]}
      draftEdited
      onSelectResult={vi.fn()}
    />,
  );
  // At once, before the parser can have loaded.
  fireEvent.click(screen.getByRole("button", { name: "Export batch CSV" }));
  await waitFor(() =>
    expect(downloadTextFile).toHaveBeenCalledExactlyOnceWith(
      "batch.csv",
      expect.stringContaining('"safe","paypal.com"'),
    ),
  );
});
