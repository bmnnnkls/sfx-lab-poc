import { MODULE_NODE_TYPE, type ModuleDefinition, type Patch, moduleUsage } from '@core'
import { type Subject, commitRename, powerCodeOf, runAction, useProjectStore, useRenameStore, useStatusStore } from '@state'
import { ActionMenu, useActionContext } from '../shared/menu'
import { RenameField, useRenaming } from '../shared/RenameField'
import { moduleBanner } from './power-look'
import type { Watched } from './RoutingChoice'
import styles from './Patcher.module.css'

interface ModuleBarProps {
  definition: ModuleDefinition
  interfaceOpen: boolean
  /** The graph that holds the use being edited: the module's host, or the owner's own graph. */
  host: Patch
  /** Where the status speaks for a use in `host`: the host's parts' flat ids start with its `prefix`. Absent where the use's way down isn't known. */
  watched?: Watched
  /** The use of this module the editor was entered through, where known. */
  opened?: string
}

/**
 * Header shown while editing a module's inside: name, where it is used, and the interface toggle. Its buttons and its
 * menu run the module's actions; a deleted module's inside closes by itself, since its path no longer leads anywhere.
 */
export const ModuleBar = ({ definition, interfaceOpen, host, watched, opened }: ModuleBarProps) => {
  const project = useProjectStore((state) => state.project)
  const context = useActionContext()
  const subject: Subject = { kind: 'module', moduleId: definition.id }
  // *Rename* from the menu selects the name in the field that is always here.
  const renaming = useRenaming(subject)
  const usage = moduleUsage(project, definition.id)

  const uses = host.nodes.filter((node) => node.type === MODULE_NODE_TYPE && node.moduleId === definition.id)
  const reading = useStatusStore((state) => (watched === undefined ? null : state.power))
  const banner = moduleBanner(uses, (id) => (watched === undefined ? undefined : powerCodeOf(reading, watched.owner, watched.domain, `${watched.prefix ?? ''}${id}`)), opened)

  const where = [...usage.tracks, ...usage.modules]
  return (
    <ActionMenu subject={subject}>
    <div className={styles.moduleBar}>
      <label className={styles.voices}>
        Module name
        <RenameField
          key={renaming ? 'renaming' : 'name'}
          className={styles.moduleName}
          name={definition.name}
          label="Module name"
          select={renaming}
          onCommit={(name) => commitRename(subject, name, context)}
          onDone={renaming ? () => useRenameStore.getState().stop() : undefined}
        />
      </label>
      <span className={styles.usage} data-testid="module-usage">
        {usage.uses === 0
          ? 'Not used yet.'
          : `Used ${usage.uses}× (${where.join(', ')}). Edits here change every use.`}
      </span>
      <button onClick={() => runAction('module.toggle-interface', subject, context)} aria-pressed={interfaceOpen}>
        Ports &amp; knobs
      </button>
      <button
        disabled={usage.uses > 0}
        title={usage.uses > 0 ? 'Remove or unlink every use first' : 'Delete this module'}
        onClick={() => runAction('module.delete', subject, context)}
      >
        Delete module
      </button>
      {banner && (
        <div className={styles.moduleBanner} role="status" data-testid="module-banner">
          {banner}
        </div>
      )}
    </div>
    </ActionMenu>
  )
}
