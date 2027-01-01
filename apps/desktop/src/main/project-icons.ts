import type { RailDatabase } from './db'
import { migrateProjectIconKey, parseProjectIcons } from '../shared/project-views'

export function migrateStoredProjectIcon(
  db: Pick<RailDatabase, 'getSetting' | 'setSetting'>,
  fromKey: string,
  toKey: string
): void {
  const icons = parseProjectIcons(db.getSetting('projectIcons', ''))
  const migrated = migrateProjectIconKey(icons, fromKey, toKey)
  if (migrated !== icons) db.setSetting('projectIcons', JSON.stringify(migrated))
}
