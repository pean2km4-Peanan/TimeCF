import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "สถานะใบสั่ง 2569 · PEA NAN",
  description: "รายงานสถานะใบสั่งและ KPI การไฟฟ้าจังหวัดน่าน พร้อมอัปเดตข้อมูลส่วนกลาง",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th">
      <body className="antialiased">{children}</body>
    </html>
  );
}
