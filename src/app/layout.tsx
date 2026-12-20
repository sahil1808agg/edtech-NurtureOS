import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';
import { routeClient, currentUser } from '../lib/db/server';
import { AppShell } from './AppShell';

export const metadata: Metadata = {
  title: 'NurtureOS',
  description: 'Understand your child\'s school report, and what to do next.',
};

async function Nav() {
  const db = await routeClient();
  const user = await currentUser(db);

  return (
    <header className="mb-10 flex items-baseline justify-between border-b border-[var(--border)] pb-4">
      <Link href="/" className="text-sm font-semibold tracking-tight">NurtureOS</Link>

      <nav className="flex items-center gap-4 text-sm">
        {user ? (
          <>
            {/* Chat and upload live inside each child's tabs now (see
                children/[id]/layout.tsx), so the top bar is just home. */}
            <Link href="/" className="font-medium hover:underline">My children</Link>
            {/* No "Monitor" link: /review is the old approval queue, and
                plans and findings no longer wait in it. The page is still
                reachable by URL if review ever comes back. */}
            {user.isOps && (
              <Link href="/observability" className="text-[var(--muted)] hover:underline">Observability</Link>
            )}
            <Link href="/settings" className="text-[var(--muted)] hover:underline">Settings</Link>
            <form action="/api/auth/signout" method="post">
              <button type="submit" className="text-[var(--muted)] hover:underline">Sign out</button>
            </form>
          </>
        ) : (
          <Link href="/signin" className="text-[var(--muted)] hover:underline">Sign in</Link>
        )}
      </nav>
    </header>
  );
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* Wide enough for the report-beside-findings split; text-only pages
            constrain themselves with their own max-width. The chat thread
            page opts out of this shell entirely — see AppShell. */}
        <AppShell nav={<Nav />}>{children}</AppShell>
      </body>
    </html>
  );
}
