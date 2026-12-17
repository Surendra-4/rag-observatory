import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { AuroraBackground } from "@/components/layout/AuroraBackground";
import { AppFrame } from "@/components/layout/AppFrame";
import { AuthProvider } from "@/lib/auth/AuthContext";
import { cn } from "@/lib/utils/cn";

// Inter, Space Grotesk and JetBrains Mono (latin, SIL Open Font License). Kept in
// the repo because fetching them from Google during the build fails now and then.
const sans = localFont({ src: "./fonts/inter.woff2", weight: "100 900", variable: "--font-sans" });
const display = localFont({
  src: "./fonts/space-grotesk.woff2",
  weight: "300 700",
  variable: "--font-display",
});
const mono = localFont({
  src: "./fonts/jetbrains-mono.woff2",
  weight: "100 800",
  variable: "--font-mono",
});

const APP_TITLE = process.env.NEXT_PUBLIC_APP_TITLE || "VectorFlow-RAG";

export const metadata: Metadata = {
  title: { default: APP_TITLE, template: `%s · ${APP_TITLE}` },
  description: "Hybrid RAG with provenance-rich retrieval.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn(sans.variable, display.variable, mono.variable)}
    >
      <body className="min-h-screen bg-bg font-sans text-fg antialiased">
        <AuroraBackground />
        <AuthProvider>
          <AppFrame>{children}</AppFrame>
        </AuthProvider>
      </body>
    </html>
  );
}
