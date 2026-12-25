"use client";

import { useSyncExternalStore } from "react";
import { MoonStar, SunMedium } from "@/components/ui/icons";
import { useTheme } from "next-themes";

import { Button } from "@/components/ui/button";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  // The server can't know the theme. Read before the mount, it would name
  // another button than the server did and break hydration.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const isDark = resolvedTheme !== "light";
  const label = !mounted
    ? "Toggle theme"
    : isDark
      ? "Switch to light theme"
      : "Switch to dark theme";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={mounted ? () => setTheme(isDark ? "light" : "dark") : undefined}
      aria-label={label}
      showTooltip
      className="rounded-full border-[var(--sx-border)] text-[var(--sx-text)] hover:bg-[var(--sx-surface)]"
    >
      {!mounted ? (
        <MoonStar className="size-[1.1875rem]" />
      ) : isDark ? (
        <SunMedium className="size-[1.1875rem]" />
      ) : (
        <MoonStar className="size-[1.1875rem]" />
      )}
    </Button>
  );
}
