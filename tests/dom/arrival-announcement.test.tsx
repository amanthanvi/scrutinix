import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { announce, Announcer, retract } from "@/components/ui/announcer";

afterEach(() => {
  announce("");
  vi.useRealTimers();
});

describe("the ?url= arrival announcement", () => {
  it("keeps a later message when an earlier arrival is taken back", () => {
    vi.useFakeTimers();
    render(<Announcer />);
    act(() => {
      announce("Arrival.");
      announce("Link copied.");
      retract("Arrival.");
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByRole("status").textContent).toBe("Link copied.");
  });
});
