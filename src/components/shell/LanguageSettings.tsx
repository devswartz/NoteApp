import { useState } from 'react';
import { patch } from '../../api.ts';
import { errorToast, useStore } from '../../store.ts';
import { t } from '../../i18n/index.ts';
import { BETA_LOCALES, LOCALES } from '../../../shared/locales.ts';
import type { User } from '../../../shared/types.ts';

/** Display name of a language in that language ("Deutsch"), with "(beta)" while its translation is an unreviewed draft. */
function languageName(tag: string): string {
  let name = tag;
  try {
    name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
  } catch {
    /* keep the tag */
  }
  return BETA_LOCALES.includes(tag) ? t('language.beta', { name }) : name;
}

/** Whether there is anything to choose: the picker stays hidden while English is the only language. */
export const hasLanguageChoice = () => LOCALES.length > 1;

/**
 * Settings → Language. The choice is saved on the account (PATCH /me `locale`) so every device follows it;
 * "Same as device" clears it and the browser's language decides.
 */
export function LanguageSettings() {
  const user = useStore((s) => s.user!);
  const [busy, setBusy] = useState(false);
  const choose = (value: string) => {
    setBusy(true);
    patch<User>('/me', { locale: value || null })
      .then((u) => useStore.setState({ user: u }))
      .catch(errorToast)
      .finally(() => setBusy(false));
  };
  return (
    <div className="setting-row">
      <div className="grow">
        <div className="setting-title" id="language-title">
          {t('language.title')}
        </div>
        <div className="muted small">{t('language.description')}</div>
      </div>
      <select aria-labelledby="language-title" value={user.locale ?? ''} disabled={busy} onChange={(e) => choose(e.target.value)}>
        <option value="">{t('language.system')}</option>
        {LOCALES.map((l) => (
          <option key={l} value={l}>
            {languageName(l)}
          </option>
        ))}
      </select>
    </div>
  );
}
