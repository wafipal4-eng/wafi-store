'use client';

import React, { FormEvent, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Eye, EyeOff, KeyRound, Loader2, ShieldCheck, Check, X } from 'lucide-react';
import { createBrowserClient } from '@supabase/ssr';

// Same cookie-based client the login page uses, so the signed-in admin session is found
const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const MIN_LENGTH = 8;

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  showLabel,
  hideLabel,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  showLabel: string;
  hideLabel: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          required
          dir="ltr"
          className="w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 pe-11 text-sm focus:outline-none focus:ring-2 focus:ring-[#064a3c]"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="absolute inset-y-0 end-0 flex items-center px-3 text-gray-500 hover:text-[#064a3c]"
          aria-label={visible ? hideLabel : showLabel}
          title={visible ? hideLabel : showLabel}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
    </div>
  );
}

function Rule({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className={`flex items-center gap-2 text-xs ${ok ? 'text-emerald-700' : 'text-gray-500'}`}>
      {ok ? <Check size={14} /> : <X size={14} />}
      {text}
    </li>
  );
}

export default function ChangePasswordPage() {
  const t = useTranslations('ChangePassword');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const longEnough = next.length >= MIN_LENGTH;
  const hasLetter = /[A-Za-z؀-ۿ]/.test(next);
  const hasNumber = /\d/.test(next);
  const matches = next.length > 0 && next === confirm;
  const differs = next.length > 0 && next !== current;
  const canSubmit = !!current && longEnough && hasLetter && hasNumber && matches && differs && !saving;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setSaving(true);

    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      const email = userData?.user?.email;
      if (userError || !email) {
        setError(t('errorSession'));
        return;
      }

      // Confirm the current password before allowing a change
      const { error: verifyError } = await supabase.auth.signInWithPassword({ email, password: current });
      if (verifyError) {
        setError(t('errorCurrent'));
        return;
      }

      const { error: updateError } = await supabase.auth.updateUser({ password: next });
      if (updateError) {
        const msg = updateError.message?.toLowerCase() ?? '';
        if (msg.includes('different')) setError(t('errorSame'));
        else if (msg.includes('weak') || msg.includes('characters') || msg.includes('should')) setError(t('errorWeak'));
        else setError(t('errorGeneric'));
        return;
      }

      if (signOutOthers) {
        await supabase.auth.signOut({ scope: 'others' }).catch(() => {});
      }

      setCurrent('');
      setNext('');
      setConfirm('');
      toast.success(t('success'));
    } catch {
      setError(t('errorGeneric'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#064a3c]">
          <KeyRound size={22} />
        </div>
        <div>
          <h1 className="text-xl font-bold text-gray-900">{t('title')}</h1>
          <p className="text-sm text-gray-500">{t('subtitle')}</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <PasswordField
          id="current-password"
          label={t('current')}
          value={current}
          onChange={setCurrent}
          autoComplete="current-password"
          showLabel={t('show')}
          hideLabel={t('hide')}
        />

        <PasswordField
          id="new-password"
          label={t('new')}
          value={next}
          onChange={setNext}
          autoComplete="new-password"
          showLabel={t('show')}
          hideLabel={t('hide')}
        />

        <PasswordField
          id="confirm-password"
          label={t('confirm')}
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          showLabel={t('show')}
          hideLabel={t('hide')}
        />

        <ul className="space-y-1 rounded-lg bg-gray-50 p-3">
          <Rule ok={longEnough} text={t('ruleLength', { min: MIN_LENGTH })} />
          <Rule ok={hasLetter && hasNumber} text={t('ruleMix')} />
          <Rule ok={matches} text={t('ruleMatch')} />
          <Rule ok={differs} text={t('ruleDifferent')} />
        </ul>

        <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={signOutOthers}
            onChange={(e) => setSignOutOthers(e.target.checked)}
            className="h-4 w-4 accent-[#064a3c]"
          />
          {t('signOutOthers')}
        </label>

        {error && (
          <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#064a3c] py-2.5 text-sm font-bold text-white transition hover:bg-[#0b5e4c] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? <Loader2 size={18} className="animate-spin" /> : <ShieldCheck size={18} />}
          {saving ? t('saving') : t('submit')}
        </button>
      </form>
    </div>
  );
}
