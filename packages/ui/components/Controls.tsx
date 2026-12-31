import React, { useEffect, useMemo, useRef, useState } from 'react';
import { positionMenu } from './positionMenu';
import type { CodexServiceTier } from '../types';
import { selectedServiceTier, serviceTierOptions } from '../utils/cli-models';
import { useI18n } from '../i18n';
import { IconCheck, IconChevronDown, IconSearch } from './Icons';

export interface SelectMenuOption {
  value: string;
  label: string;
  sublabel?: string;
  icon?: React.ReactNode;
  badge?: string;
}

interface SelectMenuProps {
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  searchable?: boolean;
  placement?: 'down' | 'up';
  compact?: boolean;
  align?: 'left' | 'right';
  menuWidth?: number;
  maxWidth?: number;
}

export function SelectMenu({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = 'Select...',
  searchable = false,
  placement = 'down',
  compact = false,
  align = 'left',
  menuWidth,
  maxWidth,
}: SelectMenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    if (searchable) {
      setTimeout(() => searchRef.current?.focus(), 20);
    }
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, searchable]);

  const active = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.sublabel || '').toLowerCase().includes(q)
    );
  }, [options, query]);

  return (
    <div
      className={`ws-select-wrap ${compact ? 'compact' : ''}`}
      ref={wrapRef}
      style={maxWidth ? { maxWidth } : undefined}
    >
      <button
        type="button"
        className={`ws-select-trigger ${compact ? 'compact' : ''} ${open ? 'open' : ''}`}
        onClick={() => {
          setOpen((prev) => {
            if (!prev) setQuery('');
            return !prev;
          });
        }}
        aria-label={ariaLabel && active ? `${ariaLabel} · ${active.label}` : undefined}
        title={active ? `${active.label}` : placeholder}
      >
        {active?.icon && <span className="ws-select-icon">{active.icon}</span>}
        <span className="ws-select-label">{active ? active.label : value || placeholder}</span>
        <span className="ws-select-caret">
          <IconChevronDown />
        </span>
      </button>

      {open && (
        <div
          ref={(menu) => positionMenu(menu, () => setOpen(false))}
          className={`ws-select-menu ${placement === 'up' ? 'up' : 'down'} ${align === 'right' ? 'right' : 'left'}`}
          style={menuWidth ? { width: menuWidth } : undefined}
        >
          {searchable && (
            <div className="ws-select-search">
              <IconSearch />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('select.search')}
              />
            </div>
          )}
          <div className="ws-select-list">
            {filtered.length === 0 ? (
              <div className="ws-select-empty">{t('select.noMatches')}</div>
            ) : (
              filtered.map((opt) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`ws-select-item ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    {opt.icon && <span className="ws-select-icon">{opt.icon}</span>}
                    <span className="ws-select-item-text">
                      <span className="ws-select-item-label">{opt.label}</span>
                      {opt.sublabel && <span className="ws-select-item-sub">{opt.sublabel}</span>}
                    </span>
                    {opt.badge && <span className="ws-badge">{opt.badge}</span>}
                    {isSelected && (
                      <span className="ws-select-check">
                        <IconCheck />
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ServiceTierMenu({ value, onChange, compact, placement }: {
  value?: CodexServiceTier;
  onChange: (tier?: CodexServiceTier) => void;
  compact?: boolean;
  placement?: SelectMenuProps['placement'];
}) {
  const { t } = useI18n();
  return (
    <SelectMenu
      ariaLabel={t('settings.serviceTier')}
      compact={compact}
      placement={placement}
      align={compact ? 'right' : 'left'}
      menuWidth={compact ? 170 : undefined}
      value={value ?? 'inherit'}
      options={serviceTierOptions(t)}
      onChange={(next) => onChange(selectedServiceTier(next))}
    />
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="ws-switch-row"
      onClick={() => onChange(!checked)}
    >
      <span className="ws-switch-label">{label}</span>
      <span className={`ws-switch-track ${checked ? 'on' : ''}`}>
        <span className="ws-switch-thumb" />
      </span>
    </button>
  );
}
