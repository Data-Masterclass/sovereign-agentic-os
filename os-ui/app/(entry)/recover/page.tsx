/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG
 *
 * I18N: converted (wave 2) — strings from the `home` namespace (`home.recover.*`, `home.auth.*`). Server errors and
 * password reasons render from their codes (wave 4, `useServerMessage`).
 */
'use client';

import { useState } from 'react';
import { useServerMessage, useTranslations } from '@core/i18n/client';
import { BrandAttribution, BrandMark, useBrand } from '@core/ui/BrandProvider';
import Link from 'next/link';
import { assessPasswordStrength } from '@core/kernel/password-strength';
import { PasswordStrengthMeter } from '@core/ui/PasswordStrengthMeter';

/* ---- Page ---- */

export default function RecoverPage() {
  const t = useTranslations('home');
  const brand = useBrand();
  const msg = useServerMessage();
  const [username, setUsername] = useState('');
  const [key, setKey] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [reasons, setReasons] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const strongEnough = assessPasswordStrength(password, username).ok;
  const passwordsMatch = password === confirm;
  const canSubmit = !!(username && key && password && confirm && passwordsMatch && strongEnough && !busy);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    setReasons([]);
    try {
      const res = await fetch('/api/auth/recover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, key, newPassword: password }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(msg(body, t('recover.failed')));
        setReasons(Array.isArray(body.issues) ? body.issues.map((i: { reason?: string }) => msg(i, i.reason ?? '', 'reason')) : (body.reasons ?? []));
      } else {
        setDone(true);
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

        {done ? (
          <div className="auth-verify-panel" style={{ marginTop: 24 }}>
            <span className="auth-verify-icon">✓</span>
            <div className="auth-verify-title">{t('recover.doneTitle')}</div>
            <div className="auth-verify-desc">{t('recover.doneDesc')}</div>
            <Link href="/signin" className="btn" style={{ display: 'inline-block' }}>
              {t('recover.backToSignIn')}
            </Link>
          </div>
        ) : (
          <>
            <div className="signin-sub" style={{ marginTop: 8 }}>{t('recover.title')}</div>
            <p style={{ margin: '10px 0 0', fontSize: 13, color: '#8a8270', lineHeight: 1.55 }}>
              {t('recover.intro')}
            </p>

            <form onSubmit={submit} className="signin-form" style={{ marginTop: 18 }}>
              <label>
                {t('auth.username')}
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoFocus
                  autoComplete="username"
                  placeholder={t('recover.usernamePlaceholder')}
                />
              </label>

              <label>
                {t('recover.key')}
                <input
                  type="text"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  autoComplete="off"
                  placeholder={t('recover.keyPlaceholder')}
                />
              </label>

              <div>
                <label>
                  {t('auth.newPassword')}
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••••••"
                  />
                </label>
                <PasswordStrengthMeter password={password} username={username} />
              </div>

              <div>
                <label>
                  {t('recover.confirmPassword')}
                  <input
                    type="password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••••••"
                  />
                </label>
                {confirm && !passwordsMatch && (
                  <span style={{ display: 'block', marginTop: 4, fontSize: 11, color: '#c0392b' }}>
                    {t('auth.mismatch')}
                  </span>
                )}
              </div>

              {error && (
                <div className="error">
                  {error}
                  {reasons.length > 0 && (
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                      {reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <button className="btn" type="submit" disabled={!canSubmit}>
                {busy ? <span className="spin" /> : t('recover.submit')}
              </button>
            </form>

            <div className="auth-foot" style={{ textAlign: 'left' }}>
              <span style={{ color: '#6a6258', fontSize: 12 }}>
                {t('recover.lostKey')}
              </span>
            </div>
            <div className="auth-foot plain">
              <Link href="/signin">{t('recover.backLink')}</Link>
            </div>
          </>
        )}
        <BrandAttribution />
      </div>
    </div>
  );
}
