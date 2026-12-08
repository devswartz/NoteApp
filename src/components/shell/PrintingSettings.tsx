// Settings → Printing (this device): whether Print and Export as PDF put the page's title on top, and the page colour.
import { useState } from 'react';
import { printPageColour, printTitles, setPrintPageColour, setPrintTitles, type PrintTitles } from '../../print/print.ts';

const TITLE_OPTIONS: { value: PrintTitles; label: string; hint: string }[] = [
  { value: 'print', label: 'Print page titles', hint: 'The title goes at the top of the first sheet of text.' },
  { value: 'skip', label: 'Don’t print page titles', hint: 'Just the page’s content.' },
  { value: 'ask', label: 'Ask me every time', hint: 'Print and Export ask, with “Include page title” ticked as you last left it.' },
];

export function PrintingSettings() {
  const [titles, setTitles] = useState(printTitles);
  const [colour, setColour] = useState(printPageColour);
  return (
    <>
      <div className="setting-row setting-row-stack">
        <div className="grow">
          <div className="setting-title" id="print-titles-title">
            Page titles
          </div>
          <div className="muted small">For Print and Export as PDF. A page holding only PDF printouts never gets a title: its pages print exactly as imported.</div>
          <div className="radio-list" role="radiogroup" aria-labelledby="print-titles-title" data-testid="print-titles">
            {TITLE_OPTIONS.map((o) => (
              <label key={o.value} className="check-label">
                <input
                  type="radio"
                  name="print-titles"
                  value={o.value}
                  checked={titles === o.value}
                  onChange={() => {
                    setPrintTitles(o.value);
                    setTitles(o.value);
                  }}
                />
                <span>
                  {o.label}
                  <span className="muted small"> · {o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="setting-title">Print page colour</div>
          <div className="muted small">Prints a coloured page’s background. Rule lines never print.</div>
        </div>
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={colour}
            aria-label="Print page colour"
            onChange={(e) => {
              setPrintPageColour(e.target.checked);
              setColour(e.target.checked);
            }}
          />
          <span className="switch-track" aria-hidden="true" />
        </label>
      </div>
    </>
  );
}
