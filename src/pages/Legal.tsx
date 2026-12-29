// Public /privacy, /terms and /support pages. The text lives in legal/*.md (plain Markdown the
// owner edits); it is bundled at build time. Works signed out and inside the desktop
// and mobile shells (in-app routes; the contact email opens via the external-link handler).
// On the web the server already sends the same text in the page (server/legalPages.ts), so it can be read
// without JavaScript; this page then draws the same markup over it.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import privacyMd from '../../legal/privacy.md?raw';
import termsMd from '../../legal/terms.md?raw';
import supportMd from '../../legal/support.md?raw';

import { APP_NAME } from '../../shared/config.ts';
import { get } from '../api.ts';
import { Markdown } from '../lib/markdown.tsx';
import { LEGAL_DEFAULT_CONTACT_EMAIL, LEGAL_DEFAULT_OPERATOR_NAME, LEGAL_DOCS, type LegalDoc } from '../../shared/legalMarkdown.ts';

const MD: Record<LegalDoc, string> = { privacy: privacyMd, terms: termsMd, support: supportMd };

export const LEGAL_DEFAULTS = { CONTACT_EMAIL: LEGAL_DEFAULT_CONTACT_EMAIL, OPERATOR_NAME: LEGAL_DEFAULT_OPERATOR_NAME, APP_NAME };

export function LegalPage({ doc }: { doc: LegalDoc }) {
  const [values, setValues] = useState<Record<string, string>>(LEGAL_DEFAULTS);
  useEffect(() => {
    // The server may override the defaults with LEGAL_CONTACT_EMAIL / LEGAL_OPERATOR_NAME.
    get<{ legalContactEmail?: string; legalOperatorName?: string }>('/auth/config')
      .then((c) =>
        setValues({
          ...LEGAL_DEFAULTS,
          ...(c.legalContactEmail ? { CONTACT_EMAIL: c.legalContactEmail } : {}),
          ...(c.legalOperatorName ? { OPERATOR_NAME: c.legalOperatorName } : {}),
        }),
      )
      .catch(() => {});
  }, []);
  useEffect(() => {
    const prev = document.title;
    document.title = `${LEGAL_DOCS[doc].title} · ${APP_NAME}`;
    return () => void (document.title = prev);
  }, [doc]);
  return (
    <div className="legal-page">
      <article className="legal-card">
        <Link className="link small" to="/">
          ← Back to {APP_NAME}
        </Link>
        <Markdown
          source={MD[doc]}
          values={values}
          link={(href, children, key) =>
            href.startsWith('/') ? (
              <Link key={key} to={href}>
                {children}
              </Link>
            ) : (
              <a key={key} href={href}>
                {children}
              </a>
            )
          }
        />
      </article>
    </div>
  );
}

/** "Privacy · Terms" links for the login screen. */
export function LegalLinks({ className = 'muted small center' }: { className?: string }) {
  return (
    <p className={className}>
      <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/support">Support</Link>
    </p>
  );
}
