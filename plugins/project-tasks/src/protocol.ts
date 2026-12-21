import type {
  ActiveContext,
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
      }
    }
    'tasks.delete': {
      input: {
        id: string
      }
      output: {
        tasks: TaskItem[]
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
      }
    }
    'tasks.clearDone': {
      input: {
        projectId: string
      }
      output: {
        removed: number
        tasks: TaskItem[]
      }
    }
    'tasks.launch': {
      input: {
        id: string
        agent?: string
        model?: string
        effort?: string
      }
      output: {
        ok: boolean
        task?: TaskItem
        tasks?: TaskItem[]
        surface?: string | null
        sessionId?: string | null
        error?: string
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
      tasks: TaskItem[]
    }
    'context.changed': {
      context: ActiveContext
      projects: ProjectSummary[]
    }
    'launchDefaults.changed': LaunchDefaults
    'uiPrefs.changed': UiPrefs
  }
}
