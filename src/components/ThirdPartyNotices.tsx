// Settings → About → Third-party notices: the licences and attributions of the open-source packages the app ships
// with. The list is generated at build time from the dependency tree (scripts/licences.mjs notices →
// /third-party-notices.json) and loaded only when asked for.
import { useMemo, useState } from 'react';
import { Button, Input } from './ui.tsx';
import { t } from '../i18n/index.ts';
import { APP_NAME } from '../../shared/config.ts';

interface Notices {
  format: number;
  packages: { name: string; version: string; licence: string; author?: string; url?: string; text?: number }[];
  texts: string[];
}

export function ThirdPartyNotices() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Notices | null | 'error'>(null);
  const [filter, setFilter] = useState('');

  const show = () => {
    setOpen(true);
    if (data && data !== 'error') return;
    setData(null);
    fetch(`${import.meta.env.BASE_URL}third-party-notices.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Notices>) : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setData('error'));
  };

  const shown = useMemo(() => {
    if (!data || data === 'error') return [];
    const q = filter.trim().toLowerCase();
    return q ? data.packages.filter((p) => p.name.toLowerCase().includes(q) || p.licence.toLowerCase().includes(q)) : data.packages;
  }, [data, filter]);

  return (
    <div className="notices">
      <div className="setting-row">
        <div className="grow">
          <div className="setting-title">{t('about.thirdParty')}</div>
          <div className="muted small">{t('about.thirdPartyDescription', { appName: APP_NAME })}</div>
        </div>
        <Button size="sm" onClick={() => (open ? setOpen(false) : show())} aria-expanded={open}>
          {open ? t('about.thirdPartyHide') : t('about.thirdPartyShow')}
        </Button>
      </div>
      {open && (
        <div className="notices-body">
          {data === null && <p className="muted small">{t('about.thirdPartyLoading')}</p>}
          {data === 'error' && <p className="muted small">{t('about.thirdPartyUnavailable')}</p>}
          {data && data !== 'error' && (
            <>
              <div className="notices-filter">
                <Input label={t('about.thirdPartyFilter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <span className="muted small">{t('about.thirdPartyCount', { count: shown.length })}</span>
              </div>
              <ul className="notices-list">
                {shown.map((p) => (
                  <li key={`${p.name}@${p.version}`}>
                    <details>
                      <summary>
                        <span className="notices-name">{p.name}</span> <span className="muted small">{p.version} · {p.licence}</span>
                      </summary>
                      <div className="notices-detail">
                        {(p.author || p.url) && (
                          <p className="small">
                            {p.author && t('about.thirdPartyBy', { author: p.author })}
                            {p.author && p.url && ' · '}
                            {p.url && /^https:\/\//.test(p.url) && (
                              <a href={p.url} target="_blank" rel="noopener noreferrer">
                                {p.url}
                              </a>
                            )}
                          </p>
                        )}
                        {p.text !== undefined ? (
                          <pre className="notices-text">{data.texts[p.text]}</pre>
                        ) : (
                          <p className="muted small">{t('about.thirdPartyNoText', { licence: p.licence })}</p>
                        )}
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
