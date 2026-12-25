import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { AppFrame } from "@/components/layout/AppFrame";
import { PreviewNotice } from "@/components/layout/PreviewNotice";
import { AuthProvider } from "@/lib/auth/AuthContext";
import { CARRY_OVER } from "@/lib/carryOver";
import { LAND_IN_ASK } from "@/lib/landing";
import { cn } from "@/lib/utils/cn";

// Hanken Grotesk and Castoro (latin, both SIL Open Font License), kept in the repo so that a build never depends on
// another company's servers and no visitor's browser asks one for a typeface.
const sans = localFont({
  src: [
    { path: "./fonts/hanken-grotesk-latin.woff2", weight: "400 700", style: "normal" },
    { path: "./fonts/hanken-grotesk-latin-italic.woff2", weight: "400 700", style: "italic" },
  ],
  variable: "--font-sans",
});
// Castoro has one weight: titles are set by size and space, never in bold.
const display = localFont({
  src: [
    { path: "./fonts/castoro-latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/castoro-latin-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-display",
});

export const metadata: Metadata = {
  title: { default: "The RAG Observatory", template: "%s · The RAG Observatory" },
  description: "Load your own files, ask them anything, and open every step that made the answer. Build your own indexes and benchmark them.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFCF7" },
    { media: "(prefers-color-scheme: dark)", color: "#161020" },
  ],
};

// Runs before the first paint: no flash of the wrong theme, and someone who is signed in and comes to the site's
// address from elsewhere lands in Ask instead of on the public home page (lib/landing).
const BEFORE_PAINT = `${CARRY_OVER}try{
var t=localStorage.getItem("rag_theme");
if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark");
${LAND_IN_ASK}
}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={cn(sans.variable, display.variable)}>
      <body>
        <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />
        <AuthProvider>
          <AppFrame>{children}</AppFrame>
        </AuthProvider>
        <PreviewNotice />
      </body>
    </html>
  );
}
