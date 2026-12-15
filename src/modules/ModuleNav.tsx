// The suite modules in the sidebar (Files; later Docs, Sheets, Slides): one row each, under the view's panel, in
// every view and in the phone drawer. Rows are the sidebar's own nav rows (NavItem: .sb-item, 16px icon), so they
// look and behave like Today / My Tasks. Only modules the server lists in /api/health (registry.ts) show.
import { useLocation } from 'react-router-dom';
import { t } from '../i18n/index.ts';
import { NavItem } from '../components/shell/TasksPanel.tsx';
import { useEnabledModules } from './useModules.ts';

export function ModuleNav({ wsId }: { wsId: string }) {
  const modules = useEnabledModules();
  const { pathname } = useLocation();
  if (!modules.length) return null;
  return (
    <div className="sb-section sb-modules" role="group" aria-label={t('modules.navLabel')}>
      {modules.map(({ id, title, navIcon: Icon }) => {
        const to = `/w/${wsId}/${id}`;
        return <NavItem key={id} to={to} active={pathname === to || pathname.startsWith(`${to}/`)} icon={<Icon size={16} />} label={title} />;
      })}
    </div>
  );
}
