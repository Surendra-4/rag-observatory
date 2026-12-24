import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { AppFrame } from "@/components/layout/AppFrame";
import { PreviewNotice } from "@/components/layout/PreviewNotice";
import { AuthProvider } from "@/lib/auth/AuthContext";

// Figtree (latin, SIL Open Font License), kept in the repo so a build never
// depends on Google's servers.
const sans = localFont({ src: "./fonts/figtree-latin.woff2", weight: "300 900", variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "The RAG Observatory", template: "%s · The RAG Observatory" },
  description: "Ask your files anything. Get answers that point to the exact line.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#161616" },
  ],
};

// Runs before the first paint: no flash of the wrong theme, and people who are
// signed in go straight to the app instead of the public home page.
const BEFORE_PAINT = `try{
var t=localStorage.getItem("vfr_theme");
if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark");
if(location.pathname==="/"&&!location.hash&&localStorage.getItem("vfr_access_token"))location.replace("/ask");
}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={sans.variable}>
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
