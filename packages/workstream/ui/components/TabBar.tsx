import React, { useEffect, useRef, useState } from 'react';
import { positionMenu } from './positionMenu';
import type { BuiltinTabKey, DynamicTab, WorkerProvider } from '../types';
import { useI18n } from '../i18n';
import {
  AgentBrandIcon,
  IconAgents,
  IconClose,
  IconFile,
  IconInbox,
  IconPlus,
  IconPr,
  IconSettings,
  IconTasks,
} from './Icons';

interface TabBarProps {
  tabs: DynamicTab[];
  activeTabId: string;
  runningCount: number;
  waitingCount: number;
  inboxCount: number;
  workerMetaById?: Map<string, { provider: WorkerProvider; running: boolean }>;
  onSelect: (id: string) => void;
  onOpenBuiltin: (key: BuiltinTabKey, title: string) => void;
  onCloseTab: (id: string) => void;
}

const MENU_ITEMS: Array<{
  key: BuiltinTabKey;
  titleKey: string;
  descKey: string;
  icon: React.ReactNode;
}> = [
  { key: 'tasks', titleKey: 'tab.tasks', descKey: 'tabbar.tasksDesc', icon: <IconTasks /> },
  { key: 'agents', titleKey: 'tab.agents', descKey: 'tabbar.agentsDesc', icon: <IconAgents /> },
  { key: 'prs', titleKey: 'tab.prs', descKey: 'tabbar.prsDesc', icon: <IconPr /> },
  { key: 'files', titleKey: 'tab.files', descKey: 'tabbar.filesDesc', icon: <IconFile /> },
  { key: 'inbox', titleKey: 'tab.inbox', descKey: 'tabbar.inboxDesc', icon: <IconInbox /> },
  { key: 'settings', titleKey: 'tab.settings', descKey: 'tabbar.settingsDesc', icon: <IconSettings /> },
];

export function TabBar({
  tabs,
  activeTabId,
  runningCount,
  waitingCount,
  inboxCount,
  workerMetaById,
  onSelect,
  onOpenBuiltin,
  onCloseTab,
}: TabBarProps) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuRef.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const total = waitingCount + runningCount;
  const openIds = new Set(tabs.map((t) => t.id));

  const tabTitle = (tab: DynamicTab): string => {
    if (tab.kind === 'builtin') {
      const key = `tab.${tab.id}` as const;
      return t(key);
    }
    return tab.title;
  };

  const renderIcon = (tab: DynamicTab) => {
    if (tab.kind === 'agent_session') {
      const meta = workerMetaById?.get(tab.workerId);
      if (meta) {
        return <AgentBrandIcon provider={meta.provider} running={meta.running} size={14} />;
      }
      return <IconAgents />;
    }
    switch (tab.id) {
      case 'tasks': return <IconTasks />;
      case 'agents': return <IconAgents />;
      case 'prs': return <IconPr />;
      case 'files': return <IconFile />;
      case 'inbox': return <IconInbox />;
      case 'settings': return <IconSettings />;
    }
  };

  return (
    <div className="ws-topbar">
      <div className="ws-tabstrip" role="tablist">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const canClose = tab.id !== 'tasks' && tab.id !== 'agents' && tab.id !== 'inbox';
          const title = tabTitle(tab);
          const breakdown = tab.id === 'agents'
            ? `${title} · ${t('agents.group.waiting')} ${waitingCount} · ${t('agents.group.running')} ${runningCount}`
            : undefined;
          const badge =
            tab.id === 'agents' && total > 0
              ? { count: total, tone: waitingCount > 0 ? 'warn' : 'ok' }
              : tab.id === 'inbox' && inboxCount > 0
                ? { count: inboxCount, tone: 'warn' }
                : null;
          return (
            <div
              key={tab.id}
              className={`ws-dtab ${isActive ? 'active' : ''}`}
              onClick={() => onSelect(tab.id)}
              role="tab"
              aria-selected={isActive}
              title={breakdown ?? title}
              aria-label={breakdown}
            >
              <span className="ws-dtab-icon">{renderIcon(tab)}</span>
              <span className="ws-dtab-label">{title}</span>
              {badge && <span className={`ws-badge ${badge.tone}`}>{badge.count}</span>}
              {canClose && (
                <button
                  className="ws-dtab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title={t('tabbar.closeTab')}
                >
                  <IconClose />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="ws-plus-wrap" ref={menuRef}>
        <button
          className={`ws-icon-btn ${menuOpen ? 'active' : ''}`}
          onClick={() => setMenuOpen((o) => !o)}
          title={t('tabbar.openView')}
        >
          <IconPlus />
        </button>

        {menuOpen && (
          <div ref={(menu) => positionMenu(menu, () => setMenuOpen(false))} className="ws-popover">
            {MENU_ITEMS.map((item) => {
              const isOpen = openIds.has(item.key);
              const itemTitle = t(item.titleKey as Parameters<typeof t>[0]);
              const itemDesc = t(item.descKey as Parameters<typeof t>[0]);
              return (
                <button
                  key={item.key}
                  className="ws-popover-item"
                  onClick={() => {
                    onOpenBuiltin(item.key, itemTitle);
                    setMenuOpen(false);
                  }}
                >
                  <span className="ws-popover-icon">{item.icon}</span>
                  <span className="ws-popover-text">
                    <span className="ws-popover-title">
                      {itemTitle}
                      {item.key === 'inbox' && inboxCount > 0 && (
                        <span className="ws-badge warn">{inboxCount}</span>
                      )}
                    </span>
                    <span className="ws-popover-desc">{itemDesc}</span>
                  </span>
                  {isOpen && <span className="ws-popover-open">{t('tabbar.open')}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
