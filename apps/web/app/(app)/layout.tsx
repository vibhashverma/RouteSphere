'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, logout, session, type SessionUser } from '@/lib/api';
import { NAV, ROLE_LABEL } from '@/lib/roles';

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  const [open, setOpen] = useState(false);

  useEffect(() => { const u = session.user; if (!u || !session.token) router.replace('/login'); else setUser(u); }, [router]);
  const unread = useQuery({ queryKey: ['unread'], enabled: !!user, refetchInterval: 15_000, queryFn: async () => (await api('/notifications?unread=true&channel=in_app&limit=1')).meta?.total as number });

  if (!user) return <div className="p-8 text-sm text-slate-500" role="status">Loading…</div>;
  const nav = NAV[user.role];
  // client-side route guard is only UX: the API rejects unauthorized calls regardless
  const allowed = nav.some((n) => path === n.href || path.startsWith(n.href + '/')) || path.startsWith('/shipments/') || path.startsWith('/track/');

  return (
    <div className="min-h-screen md:flex">
      <header className="flex items-center justify-between bg-slate-900 p-3 text-white md:hidden">
        <span className="font-bold">RouteSphere</span>
        <button className="btn btn-secondary text-slate-900" aria-expanded={open} aria-controls="sidenav" onClick={() => setOpen(!open)}>Menu</button>
      </header>
      <aside id="sidenav" className={`${open ? 'block' : 'hidden'} w-full shrink-0 bg-slate-900 text-slate-200 md:block md:w-56`}>
        <div className="hidden p-4 text-lg font-bold text-white md:block">RouteSphere</div>
        <nav aria-label="Main" className="space-y-1 px-2 pb-3">
          {nav.map((n) => (
            <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={path.startsWith(n.href) ? 'page' : undefined}
              className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${path.startsWith(n.href) ? 'bg-blue-600 text-white' : 'hover:bg-slate-800'}`}>
              {n.label}{n.href === '/notifications' && !!unread.data && <span className="rounded-full bg-red-500 px-2 text-xs text-white" aria-label={`${unread.data} unread`}>{unread.data}</span>}
            </Link>
          ))}
        </nav>
        <div className="border-t border-slate-700 p-3 text-xs">
          <div className="font-medium text-white">{user.name}</div><div className="text-slate-400">{ROLE_LABEL[user.role]}</div>
          <button className="mt-2 underline" onClick={async () => { await logout(); router.replace('/login'); }}>Sign out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-6">
        {allowed ? children : <div role="alert" className="card text-sm">You do not have access to this page. <Link className="underline" href={nav[0].href}>Go to {nav[0].label}</Link></div>}
      </main>
    </div>
  );
}
