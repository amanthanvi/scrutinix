"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "ghost" | "outline";
  size?: "default" | "sm" | "icon";
  showTooltip?: boolean;
};

// A title on a named button can be read again after its name. Cover the
// whole target with the hover hint, outside the accessibility tree.
export function ButtonTooltip({ text }: { text: string }) {
  return <span aria-hidden="true" title={text} className="absolute inset-0" />;
}

export function Button({
  className,
  variant = "ghost",
  size = "default",
  showTooltip,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(
        "sx-button sx-btn-press",
        showTooltip && "relative",
        className,
      )}
      {...props}
    >
      {children}
      {showTooltip && props["aria-label"] ? (
        <ButtonTooltip text={props["aria-label"]} />
      ) : null}
    </button>
  );
}
