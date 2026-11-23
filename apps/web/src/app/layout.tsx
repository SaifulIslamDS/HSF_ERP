import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { PreviewAccessSignOut } from "@/components/preview-access-signout";
import { getPreviewIdleMinutes, isPreviewGateEnabled } from "@/lib/preview-access";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "HSF ERP | Human Safety Foundation",
    template: "%s | HSF ERP",
  },
  description:
    "Human Safety Foundation's integrated management platform for accountable operations and sustainable impact.",
  icons: {
    icon: "/branding/hsf-mark.png",
    apple: "/branding/hsf-mark.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#008c44",
  colorScheme: "light",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The preview settings must come from the running server, including on dashboard routes.
  await connection();

  return (
    <html lang="en">
      <body>
        {children}
        <PreviewAccessSignOut
          enabled={isPreviewGateEnabled()}
          idleMinutes={getPreviewIdleMinutes()}
        />
      </body>
    </html>
  );
}
