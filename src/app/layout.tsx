export const metadata = {
  title: 'Atoms Demo · M0 skeleton',
  description: 'M0 skeleton: Next.js standalone + Drizzle/PostgreSQL + NDJSON mock run stream',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-paper text-neutral-900 font-sans antialiased">
        {children}
      </body>
    </html>
  );
}
