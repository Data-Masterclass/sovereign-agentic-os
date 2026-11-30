/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG
 *
 * I18N: converted (wave 2) — strings from the `home` namespace (`home.signin.*`). Signed out, the page uses the
 * locale cookie's language (English after sign-out). Server errors render from their code in that language.
 */
'use client';

import { Suspense, useState } from 'react';
import { useServerMessage, useTranslations } from '@core/i18n/client';
import { BrandAttribution, BrandMark, useBrand } from '@core/ui/BrandProvider';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { cookieNotKept, sessionProblem } from '@core/auth/signin-session';

function SignInForm() {
  const t = useTranslations('home');
  const brand = useBrand();
  const msg = useServerMessage();
  const params = useSearchParams();
  // Same-origin paths only — never an absolute URL (`https://…`) or a
  // protocol-relative `//host`, which would be an open-redirect footgun. The
  // OAuth authorize bounce sends a `/oauth/authorize?…` path, which passes.
  const rawNext = params.get('next') || '/';
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';

  // The sign-in field is the user's EMAIL (login-by-email). The value is still
  // posted as `username` to the login route, where the directory resolves it
  // against email OR the internal id — so an operator id still works too.
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(msg(body, t('signin.failed')));
      } else {
        // Never a silent reload: confirm the browser actually kept the session cookie (it drops a Secure cookie
        // over plain HTTP on a non-localhost host). If /api/auth/me still has no user, say why and what fixes it.
        // Only an explicit `user: null` on a 200 counts; a 500, a network error or a deactivated account
        // (`signedOut`) is not a cookie problem, and the navigation below then shows the truth.
        const meRes = await fetch('/api/auth/me', { cache: 'no-store' }).catch(() => null);
        const me = meRes?.ok ? await meRes.json().catch(() => null) : null;
        if (cookieNotKept(meRes, me)) {
          const p = sessionProblem(body?.sessionWarning, window.location);
          setError(t(p.key, p.params));
          return;
        }
        // FULL-PAGE navigation (not router.push) so Next's client router cache is
        // discarded and the app re-renders fresh under the NEW session — no stale
        // identity/domains or 404s carried over from the previous user's bundle.
        window.location.assign(next);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="signin-wrap">
      <div className="signin-card">
        {/* A custom logo (sanitised, sandboxed, only ever an <img src>) above the wordmark. */}
        {brand.hasLogo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="signin-logo" src="/brand/logo.svg" alt="" width={44} height={44} />
        ) : null}
        <div className="signin-brand">
          <BrandMark />
        </div>
        {/* The operator's login text (osUI.branding.loginText) replaces the built-in sub line. */}
        <div className="signin-sub">{brand.loginText || t('signin.sub')}</div>
        <div className="signin-firstrun">
          {t.rich('signin.firstRun', { b: (c) => <strong>{c}</strong> })}
        </div>

        <form onSubmit={submit} className="signin-form">
          <label>
            {t('signin.username')}
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              autoComplete="email"
              inputMode="email"
              placeholder={t('signin.usernamePlaceholder')}
            />
          </label>
          <label>
            {t('signin.password')}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="••••••"
            />
          </label>
          {error ? <div className="error" role="alert">{error}</div> : null}
          <button className="btn" type="submit" disabled={busy || !username || !password}>
            {busy ? <span className="spin" /> : t('signin.submit')}
          </button>
        </form>

        <div className="auth-foot">
          <Link href="/recover">{t('signin.recover')}</Link>
        </div>
        <BrandAttribution />
      </div>
    </div>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={<div className="signin-wrap" />}>
      <SignInForm />
    </Suspense>
  );
}
