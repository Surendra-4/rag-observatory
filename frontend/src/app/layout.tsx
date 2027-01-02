import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { AppFrame } from "@/components/layout/AppFrame";
import { BarColour } from "@/components/layout/BarColour";
import { Going } from "@/components/layout/Going";
import { PreviewNotice } from "@/components/layout/PreviewNotice";
import { AuthProvider } from "@/lib/auth/AuthContext";
import { BAR } from "@/lib/barColour";
import { CARRY_OVER } from "@/lib/carryOver";
import { VERIFICATION } from "@/lib/seo/meta";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site";
import { cn } from "@/lib/utils/cn";

// Hanken Grotesk and Castoro (latin, both SIL Open Font License), kept in the repo so that a build never depends on
// another company's servers and no visitor's browser asks one for a typeface.
const sans = localFont({ src: "./fonts/hanken-grotesk-latin.woff2", weight: "400 700", style: "normal", variable: "--font-sans" });
// Its italic is only for a stressed word in a chapter or a post (`em` in globals.css). By itself, so that not every page sends
// for it before anything else: it is as heavy as the upright.
const sansItalic = localFont({ src: "./fonts/hanken-grotesk-latin-italic.woff2", weight: "400 700", style: "italic", variable: "--font-sans-italic", preload: false });
// Castoro has one weight: titles are set by size and space, never in bold.
const display = localFont({
  src: [
    { path: "./fonts/castoro-latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/castoro-latin-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-display",
});

// What every page says. The rest of a page's head is its own (lib/seo/meta).
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  // The name under its icon on an iPhone. From there it opens in the browser, like any page.
  appleWebApp: { capable: false, title: SITE_NAME },
  verification: VERIFICATION,
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: BAR.light },
    { media: "(prefers-color-scheme: dark)", color: BAR.dark },
  ],
};

// Runs before the first paint: no flash of the wrong theme, and `data-signed-in` where this browser holds a sign-in, or is just
// coming back from Google or GitHub with one. So a member does not see the foot for visitors (AppFrame), and the end of the header
// is right from the start and nothing beside it moves (VisitorHeader). It sends nobody on: the site's address shows the home page
// to everyone, signed in or not.
const BEFORE_PAINT = `${CARRY_OVER}try{
var t=localStorage.getItem("rag_theme");
if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark");
if(localStorage.getItem("rag_access_token")||(location.pathname==="/auth/callback"&&location.hash.indexOf("access_token=")>-1))document.documentElement.setAttribute("data-signed-in","");
}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={cn(sans.variable, sansItalic.variable, display.variable)}>
      <body>
        <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />
        {/* What there is to read here, for programs: https://llmstxt.org. React moves it into the head. */}
        <link rel="describedby" type="text/plain" href="/llms.txt" />
        <AuthProvider>
          <AppFrame>{children}</AppFrame>
        </AuthProvider>
        <Going />
        <BarColour />
        <PreviewNotice />
      </body>
    </html>
  );
}
