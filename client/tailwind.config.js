/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          "ui-sans-serif",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "Roboto",
          "sans-serif",
        ],
        mono: [
          "JetBrains Mono",
          "Fira Code",
          "Cascadia Code",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace",
        ],
      },
      colors: {
        portus: {
          bg: "#0b0e14",
          surface: "#111622",
          elevated: "#161c2c",
          hover: "#1d2538",
          border: "rgba(148, 163, 184, 0.12)",
          accent: "#38bdf8",
        },
      },
    },
  },
  plugins: [],
};
