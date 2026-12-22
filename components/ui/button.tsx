"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "ghost" | "outline";
  size?: "default" | "sm" | "icon";
};

export function Button({
  className,
  variant = "ghost",
  size = "default",
  ...props
}: ButtonProps) {
  return (
    <button
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn("sx-button sx-btn-press", className)}
      {...props}
    />
  );
}
