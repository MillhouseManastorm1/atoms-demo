import './globals.css';

export const metadata = {
  title: 'Atoms Demo · Workbench',
  description:
    'Atoms-style AI dev workbench: chat, sandboxed preview, code editing and an append-only version chain.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-paper font-sans text-neutral-900 antialiased">
        {children}
      </body>
    </html>
  );
}
