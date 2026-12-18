import type { Config } from "tailwindcss";

const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      // Values live in globals.css, once per theme.
      colors: {
        bg: token("bg"),
        surface: token("surface"),
        "surface-raised": token("surface-raised"),
        sunken: token("sunken"),
        border: token("border"),
        "border-strong": token("border-strong"),
        fg: token("fg"),
        "fg-muted": token("fg-muted"),
        ink: token("ink"),
        "ink-fg": token("ink-fg"),
        accent: token("accent"),
        "accent-strong": token("accent-strong"),
        "accent-fg": token("accent-fg"),
        "accent-soft": token("accent-soft"),
        "accent-text": token("accent-text"),
        marker: token("marker"),
        "marker-fg": token("marker-fg"),
        warning: token("warning"),
        danger: token("danger"),
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      borderRadius: { DEFAULT: "0.75rem", card: "1.25rem", panel: "1.5rem" },
      boxShadow: {
        card: "0 1px 2px rgb(0 0 0 / 0.04), 0 8px 24px -12px rgb(0 0 0 / 0.16)",
        float: "0 2px 6px rgb(0 0 0 / 0.06), 0 16px 36px -14px rgb(0 0 0 / 0.24)",
      },
    },
  },
  plugins: [],
};

export default config;
