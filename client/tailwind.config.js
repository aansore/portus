/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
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
        canvas: "var(--bg-canvas)",
        sidebar: "var(--bg-sidebar)",
        surface: "var(--bg-surface)",
        "surface-solid": "var(--bg-surface-solid)",
        "surface-muted": "var(--bg-surface-muted)",
        "surface-hover": "var(--bg-surface-hover)",
        ink: "var(--text-primary)",
        "ink-secondary": "var(--text-secondary)",
        "ink-muted": "var(--text-muted)",
        line: "var(--border-subtle)",
        "line-strong": "var(--border-strong)",
        brand: "var(--accent)",
        "brand-hover": "var(--accent-hover)",
        "brand-soft": "var(--accent-soft)",
        "brand-text": "var(--accent-text)",
        portus: {
          bg: "#0b0e14",
          surface: "#111622",
          elevated: "#161c2c",
          hover: "#1d2538",
          border: "rgba(148, 163, 184, 0.12)",
          accent: "#38bdf8",
        },
      },
      boxShadow: {
        card: "var(--card-shadow)",
      },
    },
  },
  plugins: [],
};
