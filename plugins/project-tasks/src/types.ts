export const INBOX_PROJECT_ID = '__inbox__'
export const ALL_PROJECTS_ID = '__all__'

export type TaskStatus = 'todo' | 'doing' | 'done'
export type StatusFilter = 'all' | TaskStatus

export interface LaunchConfig {
  agent: string
  model: string
  effort: string
}

export type LaunchDefaults = LaunchConfig

export interface TaskLaunchInfo {
  agent: string
  model?: string | null
  effort?: string | null
  at: number
  surface?: string | null
  sessionId?: string | null
}

export interface TaskItem {
  id: string
  projectId: string
  title: string
  prompt: string
  status: TaskStatus
  pinned: boolean
  order: number
  createdAt: number
  updatedAt: number
  startedAt?: number | null
  completedAt?: number | null
  launchConfig?: LaunchConfig | null
  lastLaunch?: TaskLaunchInfo | null
}

export interface ArchivedTaskItem extends TaskItem {
  status: 'done'
  archivedAt: number
}

export interface ArchiveBucketMeta {
  key: string
  month: string
  count: number
}

export interface ArchiveIndex {
  version: 1
  totalCount: number
  countByProject: Record<string, number>
  buckets: ArchiveBucketMeta[]
}

export interface ArchiveSummary {
  totalCount: number
  countByProject: Record<string, number>
}

export interface ArchiveSearchResult {
  items: ArchivedTaskItem[]
  totalMatched: number
  hasMore: boolean
  totalArchived: number
}

export interface UiPrefs {
  filter: StatusFilter
  collapsed: Record<TaskStatus, boolean>
  composerLaunch?: LaunchConfig | null
  composerHeight?: number | null
}

export interface ProjectSummary {
  id: string
  name: string
  path: string
  kind: 'git' | 'folder'
  hostId?: string | null
}

export interface ActiveContext {
  workspaceId: string | null
  workspacePath: string | null
  workspaceName: string | null
  branch: string | null
  projectId: string | null
  projectName: string | null
  hostId?: string | null
  workspaceKind?: 'worktree' | 'folder' | null
}

export interface InstalledAgent {
  id: string
  name: string
  isDefault: boolean
}

export interface EffortOption {
  value: string
  label: string
}

export interface ModelOption {
  id: string
  label: string
  isDefault: boolean
  efforts: EffortOption[]
  defaultEffort?: string | null
}

export interface LaunchCatalog {
  available: boolean
  error?: string | null
  agents: InstalledAgent[]
  selectedAgent: string
  models: ModelOption[]
  modelsError?: string | null
}

export interface BoardSnapshot {
  context: ActiveContext
  projects: ProjectSummary[]
  tasks: TaskItem[]
  launchDefaults: LaunchDefaults
  uiPrefs: UiPrefs
  revision: number
  archiveSummary: ArchiveSummary
}

export const EMPTY_ARCHIVE_SUMMARY: ArchiveSummary = {
  totalCount: 0,
  countByProject: {}
}

export const DEFAULT_UI_PREFS: UiPrefs = {
  filter: 'all',
  collapsed: {
    todo: false,
    doing: false,
    done: true
  },
  composerLaunch: null,
  composerHeight: null
}

export const DEFAULT_LAUNCH_DEFAULTS: LaunchDefaults = {
  agent: '',
  model: '',
  effort: ''
}
