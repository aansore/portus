import React, { useId } from "react";
import { useResolvedUiTheme } from "../lib/theme";

interface PortusLogoProps {
  className?: string;
  variant?: "auto" | "light" | "dark";
}

export const PortusLogo: React.FC<PortusLogoProps> = ({
  className = "h-8 w-8",
  variant = "auto",
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const resolvedTheme = useResolvedUiTheme();
  const isDark = variant === "auto" ? resolvedTheme === "dark" : variant === "dark";
  const bgId = `portus-bg-${uid}`;
  const fgId = `portus-fg-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="0"
          y1="0"
          x2="0"
          y2="512"
          gradientUnits="userSpaceOnUse"
        >
          {isDark ? (
            <>
              <stop offset="0%" stopColor="#14223d" />
              <stop offset="100%" stopColor="#0b1220" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="100%" stopColor="#eaf1fb" />
            </>
          )}
        </linearGradient>
        <linearGradient
          id={fgId}
          x1="256"
          y1="118"
          x2="256"
          y2="386"
          gradientUnits="userSpaceOnUse"
        >
          {isDark ? (
            <>
              <stop offset="0%" stopColor="#7dd3fc" />
              <stop offset="50%" stopColor="#38bdf8" />
              <stop offset="100%" stopColor="#0ea5e9" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#0284c7" />
              <stop offset="50%" stopColor="#007aff" />
              <stop offset="100%" stopColor="#1d4ed8" />
            </>
          )}
        </linearGradient>
      </defs>
      {isDark ? (
        <rect width="512" height="512" rx="112" fill={`url(#${bgId})`} />
      ) : (
        <rect
          x="6"
          y="6"
          width="500"
          height="500"
          rx="108"
          fill={`url(#${bgId})`}
          stroke="#d5e2f5"
          strokeWidth="12"
        />
      )}
      <circle
        cx="256"
        cy="152"
        r="25"
        stroke={`url(#${fgId})`}
        strokeWidth="20"
      />
      <line
        x1="256"
        y1="184"
        x2="256"
        y2="368"
        stroke={`url(#${fgId})`}
        strokeWidth="28"
        strokeLinecap="round"
      />
      <line
        x1="186"
        y1="224"
        x2="326"
        y2="224"
        stroke={`url(#${fgId})`}
        strokeWidth="24"
        strokeLinecap="round"
      />
      <path
        d="M157.3 303.9 A108 108 0 0 0 354.7 303.9"
        stroke={`url(#${fgId})`}
        strokeWidth="28"
        strokeLinecap="round"
      />
      <polygon
        points="142.7,271 135,320.4 184.4,298.4"
        fill={`url(#${fgId})`}
        stroke={`url(#${fgId})`}
        strokeWidth="8"
        strokeLinejoin="round"
      />
      <polygon
        points="369.3,271 377,320.4 327.6,298.4"
        fill={`url(#${fgId})`}
        stroke={`url(#${fgId})`}
        strokeWidth="8"
        strokeLinejoin="round"
      />
    </svg>
  );
};
