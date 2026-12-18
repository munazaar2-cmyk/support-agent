import type { Metadata } from 'next';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './globals.css';

export const metadata: Metadata = {
  title: 'Quillion Agents',
  description: 'AI support agent dashboard',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
