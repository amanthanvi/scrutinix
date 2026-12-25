import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RowVerdict } from "@/components/scrutinix/result-row";

describe("RowVerdict", () => {
  // Only a Safe waits for the address check, or changes with it.
  it.each([
    ["safe", "paypal.com", "ready", "Look-alike", "suspicious"],
    ["safe", null, "failed", "Unconfirmed", "unknown"],
    ["safe", null, "ready", "Safe", "safe"],
    ["malicious", "paypal.com", "pending", "Malicious", "malicious"],
    ["suspicious", null, "failed", "Suspicious", "suspicious"],
  ] as const)(
    "names a %s row (imitates %s, address check %s) %s",
    (verdict, impersonates, anatomyStatus, word, tone) => {
      render(
        <RowVerdict
          verdict={verdict}
          impersonates={impersonates}
          anatomyStatus={anatomyStatus}
        />,
      );
      expect(screen.getByText(word).getAttribute("style")).toContain(
        `var(--sx-${tone}-fg)`,
      );
    },
  );

  it("holds a Safe row's word until it is known not to be a look-alike", () => {
    render(
      <RowVerdict verdict="safe" impersonates={null} anatomyStatus="pending" />,
    );
    expect(screen.queryByText("Safe")).toBeNull();
    expect(screen.queryByText("Look-alike")).toBeNull();
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("shows its label while there is no verdict", () => {
    render(<RowVerdict verdict={null} impersonates={null} label="Checking" />);
    expect(screen.getByText("Checking")).toBeTruthy();
  });
});
