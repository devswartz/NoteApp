// Workspace icons and the notebook glyph (docs/design/workspace-icons.md). The two must never look alike:
//   a workspace is a line icon (or an emoji) on a soft rounded tile: tinted with its colour, neutral without one;
//   a notebook is a solid book in its own colour, with a darker binder spine and rings on the left edge.
// WorkspaceIconPicker is the chooser used by New workspace and Settings → Workspaces → General.
import { useState } from 'react';
import { Briefcase, Check, Church, Folder, Heart, House, School, SmilePlus, Star, Users, type LucideIcon } from 'lucide-react';
import {
  DEFAULT_WORKSPACE_ICON,
  EMOJI_PREFIX,
  WORKSPACE_ICONS,
  WORKSPACE_ICON_COLORS,
  WORKSPACE_ICON_LABELS,
  iconEmoji,
  isPresetIcon,
  isSingleEmoji,
  type WorkspaceIconId,
} from '../../shared/workspaceIcons.ts';
import type { Workspace } from '../../shared/types.ts';
import './WorkspaceIcon.css';

const GLYPHS: Record<WorkspaceIconId, LucideIcon> = {
  folder: Folder,
  home: House,
  briefcase: Briefcase,
  church: Church,
  school: School,
  team: Users,
  heart: Heart,
  star: Star,
};

type IconSource = Pick<Workspace, 'icon' | 'iconColor'> | null | undefined;

/** A workspace's icon tile. `size`: the tile's edge in px (the glyph is ~60% of it). */
export function WorkspaceIcon({ ws, size = 18, className = '', title }: { ws: IconSource; size?: number; className?: string; title?: string }) {
  const icon = ws?.icon ?? null;
  const color = ws?.iconColor ?? null;
  const emoji = iconEmoji(icon);
  const Glyph = GLYPHS[isPresetIcon(icon) ? icon : DEFAULT_WORKSPACE_ICON];
  return (
    <span
      className={`ws-icon ${color ? 'has-color' : ''} ${emoji ? 'is-emoji' : ''} ${className}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28), ...(color ? { ['--ws-color' as string]: color } : {}) }}
      data-icon={emoji ? 'emoji' : isPresetIcon(icon) ? icon : DEFAULT_WORKSPACE_ICON}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      {emoji ? <span style={{ fontSize: Math.round(size * 0.66) }}>{emoji}</span> : <Glyph size={Math.round(size * 0.62)} strokeWidth={2.1} />}
    </span>
  );
}

/**
 * A notebook: a solid book in the notebook's colour with a binder spine and rings on its left edge, and the
 * notebook's initial on the cover (at 18px and up). `size` is the glyph's height in px.
 */
export function NotebookGlyph({ color, name, size = 18, className = '' }: { color: string; name?: string; size?: number; className?: string }) {
  const letter = size >= 16 ? name?.trim()[0]?.toUpperCase() : undefined;
  return (
    <svg className={`nb-glyph ${className}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M5 1.5h10.5a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5z" fill={color} />
      <path d="M5 1.5h3.2v17H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" fill={color} />
      <path d="M5 1.5h3.2v17H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" fill="#000" opacity="0.28" />
      <g className="nb-glyph-rings">
        <rect x="1.4" y="4.2" width="4.6" height="1.7" rx="0.85" />
        <rect x="1.4" y="9.15" width="4.6" height="1.7" rx="0.85" />
        <rect x="1.4" y="14.1" width="4.6" height="1.7" rx="0.85" />
      </g>
      {letter && (
        <text x="12.9" y="13.9" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#fff">
          {letter}
        </text>
      )}
    </svg>
  );
}

/** The icon and colour chooser (presets, "Emoji…", colours including "None"). */
export function WorkspaceIconPicker({
  icon,
  iconColor,
  onChange,
  disabled,
}: {
  icon: string | null;
  iconColor: string | null;
  onChange: (v: { icon: string | null; iconColor: string | null }) => void;
  disabled?: boolean;
}) {
  const emoji = iconEmoji(icon);
  const [emojiOpen, setEmojiOpen] = useState(!!emoji);
  const [typed, setTyped] = useState(emoji ?? '');
  const current = icon ?? DEFAULT_WORKSPACE_ICON;
  const typedOk = isSingleEmoji(typed.trim());
  return (
    <div className="ws-icon-picker" data-testid="ws-icon-picker">
      <div className="ws-icon-grid" role="radiogroup" aria-label="Icon">
        {WORKSPACE_ICONS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={current === id}
            aria-label={WORKSPACE_ICON_LABELS[id]}
            title={WORKSPACE_ICON_LABELS[id]}
            className={`ws-icon-opt ${current === id ? 'is-on' : ''}`}
            disabled={disabled}
            onClick={() => {
              setEmojiOpen(false);
              onChange({ icon: id, iconColor });
            }}
          >
            <WorkspaceIcon ws={{ icon: id, iconColor }} size={28} />
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={!!emoji}
          aria-label="Emoji…"
          title="Emoji…"
          className={`ws-icon-opt ${emoji ? 'is-on' : ''}`}
          disabled={disabled}
          onClick={() => setEmojiOpen(true)}
        >
          {emoji ? (
            <WorkspaceIcon ws={{ icon, iconColor }} size={28} />
          ) : (
            <span className="ws-icon-emoji-btn">
              <SmilePlus size={17} aria-hidden="true" />
            </span>
          )}
        </button>
      </div>
      {emojiOpen && !disabled && (
        <div className="ws-icon-emoji">
          <input
            className="input ws-icon-emoji-input"
            aria-label="Emoji"
            placeholder="Type or paste an emoji"
            value={typed}
            maxLength={32}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !typedOk) e.preventDefault(); // not a finished emoji: don't submit the dialog
            }}
            onChange={(e) => {
              const v = e.target.value;
              setTyped(v);
              if (isSingleEmoji(v.trim())) onChange({ icon: EMOJI_PREFIX + v.trim(), iconColor });
            }}
          />
          {typed && !typedOk ? (
            <span className="muted small">One emoji, please</span>
          ) : (
            <span className="muted small ws-icon-emoji-hint">Win + . (Windows) or Ctrl + ⌘ + Space (Mac) opens the emoji picker</span>
          )}
        </div>
      )}
      <div className="ws-icon-colors" role="radiogroup" aria-label="Colour">
        <button
          type="button"
          role="radio"
          aria-checked={!iconColor}
          aria-label="No colour"
          title="No colour"
          className={`ws-color-opt is-none ${!iconColor ? 'is-on' : ''}`}
          disabled={disabled}
          onClick={() => onChange({ icon, iconColor: null })}
        >
          {!iconColor && <Check size={12} aria-hidden="true" />}
        </button>
        {WORKSPACE_ICON_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={iconColor === c}
            aria-label={`Colour ${c}`}
            title={c}
            className={`ws-color-opt ${iconColor === c ? 'is-on' : ''}`}
            style={{ background: c }}
            disabled={disabled}
            onClick={() => onChange({ icon, iconColor: c })}
          >
            {iconColor === c && <Check size={12} color="#fff" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </div>
  );
}
