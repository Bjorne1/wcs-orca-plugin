import type {
  ActiveContext,
  ArchiveSearchResult,
  ArchiveSummary,
  BoardSnapshot,
  LaunchCatalog,
  LaunchConfig,
  LaunchDefaults,
  ProjectSummary,
  TaskItem,
  TaskStatus,
  UiPrefs
} from './types'

export {}

declare module 'orca' {
  interface PluginRequests {
    'board.get': {
      output: BoardSnapshot
    }
    'tasks.create': {
      input: {
        projectId: string
        title?: string
        prompt: string
        placement?: 'top' | 'bottom'
        launchConfig?: LaunchConfig | null
      }
      output: {
        task: TaskItem
        tasks: TaskItem[]
        revision: number
      }
    }
    'tasks.update': {
      input: {
        id: string
        title?: string
        prompt?: string
        status?: TaskStatus
        pinned?: boolean
        projectId?: string
        launchConfig?: LaunchConfig | null
      }
      output: {
        task: TaskItem
        tasks: TaskItem[]
        revision: number
        archivedCount?: number
        archiveSummary?: ArchiveSummary
      }
    }
    'tasks.delete': {
      input: {
        id: string
      }
      output: {
        tasks: TaskItem[]
        revision: number
      }
    }
    'tasks.reorder': {
      input: {
        id: string
        targetStatus: TaskStatus
        targetIndex: number
        pinned?: boolean
      }
      output: {
        task: TaskItem
        tasks: TaskItem[]
        revision: number
        archivedCount?: number
        archiveSummary?: ArchiveSummary
      }
    }
    'tasks.clearDone': {
      input: {
        projectId: string
      }
      output: {
        removed: number
        tasks: TaskItem[]
        revision: number
      }
    }
    'tasks.launch': {
      input: {
        id: string
        agent?: string
        model?: string
        effort?: string
        surface?: 'chat' | 'terminal'
      }
      output: {
        ok: boolean
        task?: TaskItem
        tasks?: TaskItem[]
        revision?: number
        surface?: string | null
        sessionId?: string | null
        error?: string
        canFallbackToTerminal?: boolean
        fallbackAgent?: string
      }
    }
    'archive.search': {
      input: {
        query?: string
        projectId?: string
        limit?: number
        offset?: number
      }
      output: ArchiveSearchResult
    }
    'archive.restore': {
      input: {
        id: string
        month?: string
        targetStatus?: 'todo' | 'done'
      }
      output: {
        task: TaskItem
        tasks: TaskItem[]
        revision: number
        archiveSummary: ArchiveSummary
      }
    }
    'archive.delete': {
      input: {
        id: string
        month?: string
      }
      output: {
        removed: boolean
        revision: number
        archiveSummary: ArchiveSummary
      }
    }
    'archive.run': {
      input: {
        maxAgeDays?: number
        maxDonePerProject?: number
      }
      output: {
        archived: number
        tasks: TaskItem[]
        revision: number
        archiveSummary: ArchiveSummary
      }
    }
    'launch.catalog': {
      input: {
        agent?: string
        refresh?: boolean
      }
      output: LaunchCatalog
    }
    'launch.saveDefaults': {
      input: LaunchDefaults
      output: LaunchDefaults
    }
    'ui.savePrefs': {
      input: Partial<UiPrefs>
      output: UiPrefs
    }
  }

  interface PluginPanelEvents {
    'board.changed': {
      revision: number
      archiveSummary: ArchiveSummary
    }
    'context.changed': {
      context: ActiveContext
      projects: ProjectSummary[]
    }
    'launchDefaults.changed': LaunchDefaults
    'uiPrefs.changed': UiPrefs
  }
}
