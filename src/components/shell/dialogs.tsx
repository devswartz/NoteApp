// App-wide promise-based dialogs, so any area can ask without native confirm()/prompt():
//   if (await confirmDialog({ title: 'Delete page?', confirmLabel: 'Delete', danger: true })) …
//   const name = await promptDialog({ title: 'New section', label: 'Name' });
// <DialogHost /> is mounted once by the app shell.
import { useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { Button, Dialog, Input } from '../ui.tsx';
import { WorkspaceIconPicker } from '../WorkspaceIcon.tsx';

interface ConfirmOpts {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** A third button, between Cancel and the confirm button (threeWayDialog: resolves 'alt'). */
  altLabel?: string;
  /** A checkbox above the buttons (confirmWithCheck returns its state). */
  check?: { label: string; initial?: boolean };
}

interface PromptOpts {
  title: string;
  label?: string;
  message?: ReactNode;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** A password field: masked, and the value is returned as typed (not trimmed). */
  password?: boolean;
  autoComplete?: string;
  /** A checkbox under the field (promptWithCheck returns its state). */
  check?: { label: string; initial?: boolean; hint?: string };
}

/** New workspace: its name, icon and colour (docs/design/workspace-icons.md). */
export interface WorkspaceDraft {
  name: string;
  icon: string | null;
  iconColor: string | null;
}

type Pending =
  | { type: 'confirm'; opts: ConfirmOpts; resolve: (v: boolean | 'alt' | null, checked?: boolean) => void }
  | { type: 'prompt'; opts: PromptOpts; resolve: (v: string | null, checked?: boolean) => void }
  | { type: 'workspace'; opts: { title: string; confirmLabel?: string }; resolve: (v: WorkspaceDraft | null) => void };

const useDialogs = create<{ current: Pending | null }>(() => ({ current: null }));

function open(p: Pending) {
  // A new dialog cancels whatever was open.
  const prev = useDialogs.getState().current;
  if (prev) prev.resolve(null);
  useDialogs.setState({ current: p });
}

export const confirmDialog = (opts: ConfirmOpts) => new Promise<boolean>((resolve) => open({ type: 'confirm', opts, resolve: (v) => resolve(!!v) }));
/** A choice of two: true (the confirm button), false (the cancel button) or null (dismissed). */
export const chooseDialog = (opts: ConfirmOpts) => new Promise<boolean | null>((resolve) => open({ type: 'confirm', opts, resolve: (v) => resolve(v === 'alt' ? null : v) }));
/** Confirm, the alternative (`altLabel`) or neither: 'confirm' | 'alt' | null (cancelled or dismissed). */
export const threeWayDialog = (opts: ConfirmOpts & { altLabel: string }) =>
  new Promise<'confirm' | 'alt' | null>((resolve) => open({ type: 'confirm', opts, resolve: (v) => resolve(v === true ? 'confirm' : v === 'alt' ? 'alt' : null) }));
/** Confirm with a checkbox (`opts.check`): the box's state when confirmed, null when cancelled or dismissed. */
export const confirmWithCheck = (opts: ConfirmOpts & { check: NonNullable<ConfirmOpts['check']> }) =>
  new Promise<{ checked: boolean } | null>((resolve) => open({ type: 'confirm', opts, resolve: (v, checked) => resolve(v === true ? { checked: !!checked } : null) }));
export const promptDialog = (opts: PromptOpts) => new Promise<string | null>((resolve) => open({ type: 'prompt', opts, resolve }));
/** A prompt with a checkbox (`opts.check`): the value and the box's state, or null when cancelled. */
export const promptWithCheck = (opts: PromptOpts & { check: NonNullable<PromptOpts['check']> }) =>
  new Promise<{ value: string; checked: boolean } | null>((resolve) => open({ type: 'prompt', opts, resolve: (v, checked) => resolve(v === null ? null : { value: v, checked: !!checked }) }));

/** Name a new workspace and pick its icon and colour; null when cancelled. */
export const workspaceDialog = (opts: { title: string; confirmLabel?: string }) =>
  new Promise<WorkspaceDraft | null>((resolve) => open({ type: 'workspace', opts, resolve }));

export function DialogHost() {
  const current = useDialogs((s) => s.current);
  // The typed value belongs to one dialog: a new one starts from its `initial`. (Resetting it in an effect raced with
  // typing: text entered right after the dialog appeared could be wiped.)
  const [typed, setTyped] = useState<{ for: Pending | null; value: string }>({ for: null, value: '' });
  const value = typed.for === current ? typed.value : current?.type === 'prompt' ? (current.opts.initial ?? '') : '';
  const setValue = (v: string) => setTyped({ for: current, value: v });
  const [ticked, setTicked] = useState<{ for: Pending | null; on: boolean }>({ for: null, on: false });
  const checked = ticked.for === current ? ticked.on : current && current.type !== 'workspace' ? !!current.opts.check?.initial : false;
  const [look, setLook] = useState<{ for: Pending | null; icon: string | null; iconColor: string | null }>({ for: null, icon: null, iconColor: null });
  if (!current) return null;

  if (current.type === 'workspace') {
    const icon = look.for === current ? look : { icon: null, iconColor: null };
    const done = (ok: boolean) => {
      useDialogs.setState({ current: null });
      current.resolve(ok && value.trim() ? { name: value.trim(), icon: icon.icon, iconColor: icon.iconColor } : null);
    };
    return (
      <Dialog open size="sm" onClose={() => done(false)} title={current.opts.title}>
        <form
          className="dialog-form"
          onSubmit={(e) => {
            e.preventDefault();
            done(true);
          }}
        >
          <Input label="Name" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <div className="field">
            <span className="field-label">Icon</span>
            <WorkspaceIconPicker icon={icon.icon} iconColor={icon.iconColor} onChange={(v) => setLook({ for: current, ...v })} />
          </div>
          <div className="dialog-foot flush">
            <Button variant="ghost" onClick={() => done(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!value.trim()}>
              {current.opts.confirmLabel ?? 'Create'}
            </Button>
          </div>
        </form>
      </Dialog>
    );
  }

  const finish = (v: boolean | 'alt' | null) => {
    useDialogs.setState({ current: null });
    if (current.type === 'confirm') current.resolve(v, checked);
    else current.resolve(v === true && value.trim() ? (current.opts.password ? value : value.trim()) : null, checked);
  };

  if (current.type === 'confirm') {
    const o = current.opts;
    return (
      <Dialog
        open
        size="sm"
        onClose={() => finish(null)}
        title={o.title}
        description={o.message}
        footer={
          <>
            <Button variant="ghost" onClick={() => finish(false)}>
              {o.cancelLabel ?? 'Cancel'}
            </Button>
            {o.altLabel && (
              <Button variant="secondary" onClick={() => finish('alt')}>
                {o.altLabel}
              </Button>
            )}
            <Button variant={o.danger ? 'danger' : 'primary'} onClick={() => finish(true)} autoFocus>
              {o.confirmLabel ?? 'OK'}
            </Button>
          </>
        }
      >
        {o.check && (
          <label className="check-label dialog-check">
            <input type="checkbox" checked={checked} onChange={(e) => setTicked({ for: current, on: e.target.checked })} />
            <span>{o.check.label}</span>
          </label>
        )}
      </Dialog>
    );
  }

  const o = current.opts;
  return (
    <Dialog open size="sm" onClose={() => finish(false)} title={o.title} description={o.message}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          finish(true);
        }}
      >
        <Input
          label={o.label}
          value={value}
          placeholder={o.placeholder}
          type={o.password ? 'password' : undefined}
          autoComplete={o.autoComplete}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
        />
        {o.check && (
          <label className="check-label dialog-check">
            <input type="checkbox" checked={checked} onChange={(e) => setTicked({ for: current, on: e.target.checked })} />
            <span>
              {o.check.label}
              {o.check.hint && <span className="muted small"> · {o.check.hint}</span>}
            </span>
          </label>
        )}
        <div className="dialog-foot flush">
          <Button variant="ghost" onClick={() => finish(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!value.trim()}>
            {o.confirmLabel ?? 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
