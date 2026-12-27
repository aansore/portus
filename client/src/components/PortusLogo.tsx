import React from "react";
import portusLogoUrl from "../assets/portus-logo.png";

interface PortusLogoProps {
  className?: string;
  variant?: "auto" | "light" | "dark";
}

export const PortusLogo: React.FC<PortusLogoProps> = ({
  className = "h-8 w-8",
}) => {
  return (
    <img
      src={portusLogoUrl}
      alt="Portus"
      draggable={false}
      className={`select-none object-contain ${className}`}
    />
  );
};
