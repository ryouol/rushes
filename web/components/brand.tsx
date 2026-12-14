import Link from "next/link";
import type { ComponentProps } from "react";

export function Brand({
  compact = false,
  className = "",
  href = "/",
  label,
  onNavigate,
}: {
  compact?: boolean;
  className?: string;
  href?: string;
  label?: string;
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
}) {
  return (
    <Link
      href={href}
      onNavigate={onNavigate}
      prefetch={onNavigate ? false : undefined}
      className={`brand ${className}`}
      aria-label={label || (href === "/" ? "RUSHES home" : "RUSHES dashboard")}
    >
      <img
        src="/brand/mark.png"
        alt=""
        width={32}
        height={32}
        className="brand-symbol"
      />
      {!compact && <span>rushes</span>}
    </Link>
  );
}
