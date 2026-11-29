'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { session } from '@/lib/api';
import { HOME } from '@/lib/roles';

export default function Index() {
  const r = useRouter();
  useEffect(() => { const u = session.user; r.replace(u ? HOME[u.role] : '/login'); }, [r]);
  return null;
}
