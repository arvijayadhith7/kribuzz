import type { Metadata, Viewport } from 'next';
import './globals.css';
import { NavBar } from '@/components/ui';
import { SwRegister } from '@/components/SwRegister';

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'Real-time cricket match centre: ball-by-ball scoring, predictions, chat and grounded AI.',
  manifest: '/manifest.webmanifest',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0b1210' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:p-2 focus:text-black">Skip to content</a>
        <NavBar />
        <main id="main" className="mx-auto max-w-6xl px-4 py-4">{children}</main>
        <SwRegister />
      </body>
    </html>
  );
}
