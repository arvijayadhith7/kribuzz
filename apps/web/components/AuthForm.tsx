'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { UserDTO } from '@krikbuzz/shared';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/store';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const setAuth = useAuth((s) => s.setAuth);
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const body = mode === 'signup' ? f : { email: f.email, password: f.password };
      const r = await api<{ token: string; user: UserDTO }>(`/api/auth/${mode}`, { body });
      setAuth(r.token, r.user);
      router.push('/');
    } catch (e2) {
      const er = e2 as ApiError;
      setErr(er.status === 409 ? 'An account with this email already exists. Try logging in.' : er.status === 401 ? 'Wrong email or password.' : er.status === 429 ? 'Too many attempts. Please wait a minute.' : er.body?.details?.[0]?.message ?? er.message);
    } finally { setBusy(false); }
  };
  const field = (k: 'name' | 'email' | 'password', label: string, type: string, extra: object = {}) => (
    <div>
      <label htmlFor={k} className="mb-1 block text-sm font-medium">{label}</label>
      <input id={k} className="input" type={type} required value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} />
    </div>
  );
  return (
    <form onSubmit={submit} className="card mx-auto mt-6 max-w-md space-y-4" aria-labelledby="auth-title">
      <h1 id="auth-title" className="text-2xl font-extrabold">{mode === 'login' ? 'Welcome back' : 'Join Krikbuzz Live'}</h1>
      {mode === 'signup' && field('name', 'Display name', 'text', { maxLength: 60, autoComplete: 'nickname' })}
      {field('email', 'Email', 'email', { autoComplete: 'email' })}
      {field('password', 'Password', 'password', { minLength: mode === 'signup' ? 8 : 1, autoComplete: mode === 'signup' ? 'new-password' : 'current-password' })}
      {mode === 'signup' && <p className="text-xs text-slate-400">At least 8 characters.</p>}
      {err && <p role="alert" className="text-sm text-rose-300">{err}</p>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
      <p className="text-center text-sm text-slate-400">
        {mode === 'login' ? <>New here? <Link className="underline" href="/signup">Sign up</Link></> : <>Already have an account? <Link className="underline" href="/login">Log in</Link></>}
      </p>
    </form>
  );
}
