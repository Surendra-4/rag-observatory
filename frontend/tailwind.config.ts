import type { Config } from "tailwindcss";

const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "class",
  // A tap on a phone leaves no hover look behind.
  future: { hoverOnlyWhenSupported: true },
  theme: {
    // Tailwind's own, in rem: whoever sets larger letters in the browser gets the layout for as many letters as fit, and not the
    // one of a wide window with everything in it too large. All the others in the code are in rem too, or `min-[...]` would not work.
    screens: { sm: "40rem", md: "48rem", lg: "64rem", xl: "80rem", "2xl": "96rem" },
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
        success: token("success"),
        "success-fg": token("success-fg"),
        warning: token("warning"),
        danger: token("danger"),
        "danger-fg": token("danger-fg"),
        gold: token("gold"),
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        // Titles, a question as it was asked, titles of files and posts, numerals.
        display: ["var(--font-display)", "Georgia", "serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      borderRadius: { DEFAULT: "0.375rem", card: "0.75rem", panel: "1rem" },
      boxShadow: { card: "var(--shadow-card)", float: "var(--shadow-float)" },
    },
  },
  plugins: [],
};

export default config;
