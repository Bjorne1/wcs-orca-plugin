import {
  ALL_PROJECTS_ID,
  DEFAULT_LAUNCH_DEFAULTS,
  DEFAULT_UI_PREFS,
  INBOX_PROJECT_ID,
  type ArchiveBucketMeta,
  type ArchiveIndex,
  type ArchiveSummary,
  type ArchivedTaskItem,
  type LaunchConfig,
  type LaunchDefaults,
  type StatusFilter,
  type TaskItem,
  type TaskLaunchInfo,
  type TaskStatus,
  type UiPrefs
} from './types'

export const TASK_STORAGE_KEY = 'tasks:v1'
export const ARCHIVE_INDEX_KEY = 'archive-index:v1'
export const ARCHIVE_BUCKET_PREFIX = 'tasks-archive:v1:'
export const LAUNCH_DEFAULTS_KEY = 'launch-defaults:v1'
export const UI_PREFS_KEY = 'ui-prefs:v1'

export const AUTO_ARCHIVE_DAYS = 7
export const MAX_ACTIVE_DONE_PER_PROJECT = 20
export const DEFAULT_ARCHIVE_SEARCH_LIMIT = 30
export const MAX_ARCHIVE_SEARCH_LIMIT = 100

const MS_PER_DAY = 86_400_000

export const MAX_TITLE_LENGTH = 160
export const MAX_PROMPT_LENGTH = 32000

const VALID_STATUSES = new Set<TaskStatus>(['todo', 'doing', 'done'])
const VALID_FILTERS = new Set<StatusFilter>(['all', 'todo', 'doing', 'done'])

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && VALID_STATUSES.has(value as TaskStatus)
}

export function displayTitle(task: Pick<TaskItem, 'title' | 'prompt'>): string {
  const title = task.title.trim()
  if (title) return title
  const firstLine = task.prompt
    .trim()
    .split(/\r?\n/, 1)[0]
    ?.trim()
  if (firstLine) return firstLine.slice(0, MAX_TITLE_LENGTH)
  return '未命名任务'
}

export function launchPromptText(task: Pick<TaskItem, 'title' | 'prompt'>): string {
  const prompt = task.prompt.trim()
  if (prompt) return prompt
  return task.title.trim()
}

export function normalizeStoredTasks(raw: unknown): TaskItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks)
      ? (raw as { tasks: unknown[] }).tasks
      : []

  const result: TaskItem[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const obj = entry as Record<string, unknown>
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : ''
    if (!id || seen.has(id)) continue
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, MAX_TITLE_LENGTH) : ''
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.slice(0, MAX_PROMPT_LENGTH) : ''
    if (!title && !prompt.trim()) continue
    seen.add(id)
    const status: TaskStatus = isTaskStatus(obj.status) ? obj.status : 'todo'
    const projectId =
      typeof obj.projectId === 'string' && obj.projectId.trim()
        ? obj.projectId.trim()
        : INBOX_PROJECT_ID
    const now = Date.now()
    const createdAt = typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : now
    const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt
    const order = typeof obj.order === 'number' && Number.isFinite(obj.order) ? obj.order : result.length
    const startedAt = typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt) ? obj.startedAt : null
    const completedAt = typeof obj.completedAt === 'number' && Number.isFinite(obj.completedAt) ? obj.completedAt : null

    let lastLaunch: TaskLaunchInfo | null = null
    if (obj.lastLaunch && typeof obj.lastLaunch === 'object') {
      const l = obj.lastLaunch as Record<string, unknown>
      if (typeof l.agent === 'string' && l.agent.trim()) {
        lastLaunch = {
          agent: l.agent.trim(),
          model: typeof l.model === 'string' ? l.model : null,
          effort: typeof l.effort === 'string' ? l.effort : null,
          at: typeof l.at === 'number' && Number.isFinite(l.at) ? l.at : updatedAt,
          surface: typeof l.surface === 'string' ? l.surface : null,
          sessionId: typeof l.sessionId === 'string' ? l.sessionId : null
        }
      }
    }

    const launchConfig = normalizeLaunchConfig(obj.launchConfig)

    result.push({
      id,
      projectId,
      title,
      prompt,
      status,
      pinned: Boolean(obj.pinned),
      order,
      createdAt,
      updatedAt,
      startedAt,
      completedAt,
      launchConfig,
      lastLaunch
    })
  }
  return sortTasks(result)
}

export function normalizeLaunchConfig(raw: unknown): LaunchConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  return {
    agent: typeof obj.agent === 'string' ? obj.agent.trim() : '',
    model: typeof obj.model === 'string' ? obj.model.trim() : '',
    effort: typeof obj.effort === 'string' ? obj.effort.trim() : ''
  }
}

export function normalizeLaunchDefaults(raw: unknown): LaunchDefaults {
  return normalizeLaunchConfig(raw) ?? { ...DEFAULT_LAUNCH_DEFAULTS }
}

export function resolveEffectiveLaunchConfig(
  taskLaunch: LaunchConfig | null | undefined,
  defaults: LaunchDefaults,
  explicit?: Partial<LaunchConfig> | null
): LaunchConfig {
  const expAgent = explicit?.agent?.trim() ?? ''
  const expModel = explicit?.model?.trim() ?? ''
  const expEffort = explicit?.effort?.trim() ?? ''

  if (expAgent || expModel || expEffort) {
    const base = taskLaunch
      ? resolveEffectiveLaunchConfig(taskLaunch, defaults, null)
      : defaults
    const agent = expAgent || base.agent
    const sameAgent = !expAgent || expAgent === base.agent
    const model = expModel || (sameAgent ? base.model : '')
    const sameModel = sameAgent && (!expModel || expModel === base.model)
    const effort = expEffort || (sameModel ? base.effort : '')
    return { agent, model, effort }
  }

  if (!taskLaunch) {
    return {
      agent: defaults.agent,
      model: defaults.model,
      effort: defaults.effort
    }
  }

  const taskAgent = taskLaunch.agent.trim()
  const taskModel = taskLaunch.model.trim()
  const taskEffort = taskLaunch.effort.trim()
  const agent = taskAgent || defaults.agent
  const sameAgentAsDefault = !taskAgent || taskAgent === defaults.agent
  const model = taskModel || (sameAgentAsDefault ? defaults.model : '')
  const sameModelAsDefault = sameAgentAsDefault && (!taskModel || taskModel === defaults.model)
  const effort = taskEffort || (sameModelAsDefault ? defaults.effort : '')
  return { agent, model, effort }
}

export const MIN_COMPOSER_HEIGHT = 80
export const MAX_COMPOSER_HEIGHT = 480

export function normalizeComposerHeight(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return Math.round(Math.max(MIN_COMPOSER_HEIGHT, Math.min(MAX_COMPOSER_HEIGHT, raw)))
}

export function normalizeUiPrefs(raw: unknown): UiPrefs {
  if (!raw || typeof raw !== 'object') {
    return {
      filter: DEFAULT_UI_PREFS.filter,
      collapsed: { ...DEFAULT_UI_PREFS.collapsed },
      composerLaunch: null,
      composerHeight: null
    }
  }
  const obj = raw as Record<string, unknown>
  const filter: StatusFilter =
    typeof obj.filter === 'string' && VALID_FILTERS.has(obj.filter as StatusFilter)
      ? (obj.filter as StatusFilter)
      : DEFAULT_UI_PREFS.filter
  const c = obj.collapsed && typeof obj.collapsed === 'object' ? (obj.collapsed as Record<string, unknown>) : {}
  return {
    filter,
    collapsed: {
      todo: typeof c.todo === 'boolean' ? c.todo : DEFAULT_UI_PREFS.collapsed.todo,
      doing: typeof c.doing === 'boolean' ? c.doing : DEFAULT_UI_PREFS.collapsed.doing,
      done: typeof c.done === 'boolean' ? c.done : DEFAULT_UI_PREFS.collapsed.done
    },
    composerLaunch: normalizeLaunchConfig(obj.composerLaunch),
    composerHeight: normalizeComposerHeight(obj.composerHeight)
  }
}

const STATUS_RANK: Record<TaskStatus, number> = { todo: 0, doing: 1, done: 2 }

export function sortTasks(tasks: readonly TaskItem[]): TaskItem[] {
  return [...tasks].sort((a, b) => {
    if (a.projectId !== b.projectId) return a.projectId.localeCompare(b.projectId)
    if (a.status !== b.status) return STATUS_RANK[a.status] - STATUS_RANK[b.status]
    if (a.status === 'todo' && a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.order !== b.order) return a.order - b.order
    return b.updatedAt - a.updatedAt
  })
}

function compareInBucket(a: TaskItem, b: TaskItem): number {
  if (a.status === 'todo' && a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.order !== b.order) return a.order - b.order
  return b.updatedAt - a.updatedAt
}

function reindexBucket(tasks: TaskItem[], projectId: string, status: TaskStatus): TaskItem[] {
  const bucket = tasks
    .filter((t) => t.projectId === projectId && t.status === status)
    .sort(compareInBucket)
  const orderMap = new Map<string, number>()
  bucket.forEach((item, index) => orderMap.set(item.id, index))
  return tasks.map((t) => {
    const nextOrder = orderMap.get(t.id)
    return nextOrder === undefined || nextOrder === t.order ? t : { ...t, order: nextOrder }
  })
}

export function createTask(
  tasks: readonly TaskItem[],
  input: {
    id: string
    projectId: string
    title?: string
    prompt: string
    placement?: 'top' | 'bottom'
    launchConfig?: LaunchConfig | null
    now?: number
  }
): { task: TaskItem; tasks: TaskItem[] } {
  const title = (input.title ?? '').trim().slice(0, MAX_TITLE_LENGTH)
  const prompt = input.prompt.slice(0, MAX_PROMPT_LENGTH)
  if (!title && !prompt.trim()) {
    throw Object.assign(new Error('任务提示词不能为空'), { code: 'invalid_params' })
  }
  const projectId = input.projectId.trim() || INBOX_PROJECT_ID
  const now = input.now ?? Date.now()
  const placement = input.placement ?? 'top'

  const existingUnpinnedTodo = tasks
    .filter((t) => t.projectId === projectId && t.status === 'todo' && !t.pinned)
    .sort((a, b) => a.order - b.order)

  const order =
    placement === 'top'
      ? (existingUnpinnedTodo[0]?.order ?? 0) - 1
      : (existingUnpinnedTodo[existingUnpinnedTodo.length - 1]?.order ?? -1) + 1

  const task: TaskItem = {
    id: input.id,
    projectId,
    title,
    prompt,
    status: 'todo',
    pinned: false,
    order,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: null,
    launchConfig: normalizeLaunchConfig(input.launchConfig),
    lastLaunch: null
  }

  const next = reindexBucket([...tasks, task], projectId, 'todo')
  const saved = next.find((t) => t.id === task.id) ?? task
  return { task: saved, tasks: sortTasks(next) }
}

export function updateTask(
  tasks: readonly TaskItem[],
  input: {
    id: string
    title?: string
    prompt?: string
    status?: TaskStatus
    pinned?: boolean
    projectId?: string
    launchConfig?: LaunchConfig | null
    lastLaunch?: TaskLaunchInfo | null
    now?: number
  }
): { task: TaskItem; tasks: TaskItem[] } {
  const existing = tasks.find((t) => t.id === input.id)
  if (!existing) {
    throw Object.assign(new Error('任务不存在'), { code: 'invalid_params' })
  }

  const now = input.now ?? Date.now()
  const nextTitle = input.title !== undefined ? input.title.trim().slice(0, MAX_TITLE_LENGTH) : existing.title
  const nextPrompt = input.prompt !== undefined ? input.prompt.slice(0, MAX_PROMPT_LENGTH) : existing.prompt
  if (!nextTitle && !nextPrompt.trim()) {
    throw Object.assign(new Error('任务标题和提示词不能同时为空'), { code: 'invalid_params' })
  }

  const nextProjectId = input.projectId !== undefined && input.projectId.trim() ? input.projectId.trim() : existing.projectId
  const nextStatus = input.status ?? existing.status
  const nextPinned = input.pinned !== undefined ? Boolean(input.pinned) : existing.pinned
  const bucketChanged = nextStatus !== existing.status || nextProjectId !== existing.projectId
  const pinChanged = nextPinned !== existing.pinned

  let nextOrder = existing.order
  if (bucketChanged) {
    const targetBucket = tasks
      .filter(
        (t) =>
          t.id !== existing.id &&
          t.projectId === nextProjectId &&
          t.status === nextStatus &&
          (nextStatus !== 'todo' || t.pinned === nextPinned)
      )
      .sort((a, b) => a.order - b.order)
    nextOrder = (targetBucket[0]?.order ?? 0) - 1
  } else if (pinChanged && nextStatus === 'todo') {
    const samePinGroup = tasks
      .filter((t) => t.id !== existing.id && t.projectId === nextProjectId && t.status === 'todo' && t.pinned === nextPinned)
      .sort((a, b) => a.order - b.order)
    nextOrder = (samePinGroup[0]?.order ?? 0) - 1
  }

  let startedAt = existing.startedAt ?? null
  let completedAt = existing.completedAt ?? null
  if (nextStatus !== existing.status) {
    if (nextStatus === 'doing') {
      startedAt = now
      completedAt = null
    } else if (nextStatus === 'done') {
      completedAt = now
    } else if (nextStatus === 'todo') {
      completedAt = null
    }
  }

  const updated: TaskItem = {
    ...existing,
    projectId: nextProjectId,
    title: nextTitle,
    prompt: nextPrompt,
    status: nextStatus,
    pinned: nextPinned,
    order: nextOrder,
    updatedAt: now,
    startedAt,
    completedAt,
    launchConfig:
      input.launchConfig !== undefined
        ? normalizeLaunchConfig(input.launchConfig)
        : existing.launchConfig ?? null,
    lastLaunch: input.lastLaunch !== undefined ? input.lastLaunch : existing.lastLaunch ?? null
  }

  let next = tasks.map((t) => (t.id === existing.id ? updated : t))
  if (bucketChanged) {
    next = reindexBucket(next, existing.projectId, existing.status)
    next = reindexBucket(next, nextProjectId, nextStatus)
  } else if (pinChanged) {
    next = reindexBucket(next, nextProjectId, nextStatus)
  }

  const saved = next.find((t) => t.id === existing.id) ?? updated
  return { task: saved, tasks: sortTasks(next) }
}

export function deleteTask(tasks: readonly TaskItem[], id: string): TaskItem[] {
  const existing = tasks.find((t) => t.id === id)
  if (!existing) return [...tasks]
  const remaining = tasks.filter((t) => t.id !== id)
  return sortTasks(reindexBucket(remaining, existing.projectId, existing.status))
}

export function reorderTask(
  tasks: readonly TaskItem[],
  input: {
    id: string
    targetStatus: TaskStatus
    targetIndex: number
    pinned?: boolean
    now?: number
  }
): { task: TaskItem; tasks: TaskItem[] } {
  const existing = tasks.find((t) => t.id === input.id)
  if (!existing) {
    throw Object.assign(new Error('任务不存在'), { code: 'invalid_params' })
  }

  const now = input.now ?? Date.now()
  const statusChanged = existing.status !== input.targetStatus

  let startedAt = existing.startedAt ?? null
  let completedAt = existing.completedAt ?? null
  if (statusChanged) {
    if (input.targetStatus === 'doing') {
      startedAt = now
      completedAt = null
    } else if (input.targetStatus === 'done') {
      completedAt = now
    } else {
      completedAt = null
    }
  }

  const targetList = tasks
    .filter((t) => t.id !== existing.id && t.projectId === existing.projectId && t.status === input.targetStatus)
    .sort(compareInBucket)

  const clampedIndex = Math.max(0, Math.min(targetList.length, Math.trunc(input.targetIndex)))

  let nextPinned = input.pinned !== undefined ? Boolean(input.pinned) : existing.pinned
  if (input.targetStatus === 'todo' && input.pinned === undefined) {
    const pinnedCount = targetList.filter((t) => t.pinned).length
    if (pinnedCount > 0) {
      if (clampedIndex < pinnedCount) {
        nextPinned = true
      } else if (clampedIndex > pinnedCount) {
        nextPinned = false
      }
    }
  }

  const moved: TaskItem = {
    ...existing,
    status: input.targetStatus,
    pinned: nextPinned,
    updatedAt: statusChanged ? now : existing.updatedAt,
    startedAt,
    completedAt
  }

  targetList.splice(clampedIndex, 0, moved)

  const orderMap = new Map<string, number>()
  targetList.forEach((item, index) => orderMap.set(item.id, index))

  let next = tasks.map((t) => {
    if (t.id === existing.id) {
      return { ...moved, order: orderMap.get(t.id) ?? clampedIndex }
    }
    const reindexed = orderMap.get(t.id)
    return reindexed === undefined ? t : { ...t, order: reindexed }
  })

  if (statusChanged) {
    next = reindexBucket(next, existing.projectId, existing.status)
  }

  const saved = next.find((t) => t.id === existing.id) ?? moved
  return { task: saved, tasks: sortTasks(next) }
}

export function clearDoneTasks(
  tasks: readonly TaskItem[],
  projectId: string
): { removed: number; tasks: TaskItem[] } {
  const next = tasks.filter((t) => {
    if (t.status !== 'done') return true
    if (projectId === ALL_PROJECTS_ID) return false
    return t.projectId !== projectId
  })
  return {
    removed: tasks.length - next.length,
    tasks: sortTasks(next)
  }
}

export function archiveMonthFromTimestamp(ts: number): string {
  const safe = Number.isFinite(ts) && ts > 0 ? ts : Date.now()
  const d = new Date(safe)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

export function archiveBucketKey(month: string): string {
  return `${ARCHIVE_BUCKET_PREFIX}${month}`
}

export function emptyArchiveIndex(): ArchiveIndex {
  return {
    version: 1,
    totalCount: 0,
    countByProject: {},
    buckets: []
  }
}

export function archiveSummaryFromIndex(index: ArchiveIndex): ArchiveSummary {
  return {
    totalCount: index.totalCount,
    countByProject: { ...index.countByProject }
  }
}

export function normalizeArchiveIndex(raw: unknown): ArchiveIndex {
  if (!raw || typeof raw !== 'object') return emptyArchiveIndex()
  const obj = raw as Record<string, unknown>

  const bucketsRaw = Array.isArray(obj.buckets) ? obj.buckets : []
  const seenMonths = new Set<string>()
  const buckets: ArchiveBucketMeta[] = []
  for (const item of bucketsRaw) {
    if (!item || typeof item !== 'object') continue
    const b = item as Record<string, unknown>
    const month = typeof b.month === 'string' && /^\d{4}-\d{2}$/.test(b.month) ? b.month : ''
    if (!month || seenMonths.has(month)) continue
    const count = typeof b.count === 'number' && Number.isFinite(b.count) && b.count > 0 ? Math.trunc(b.count) : 0
    if (count <= 0) continue
    seenMonths.add(month)
    buckets.push({
      key: typeof b.key === 'string' && b.key.trim() ? b.key.trim() : archiveBucketKey(month),
      month,
      count
    })
  }
  buckets.sort((a, b) => b.month.localeCompare(a.month))

  const countByProject: Record<string, number> = {}
  if (obj.countByProject && typeof obj.countByProject === 'object') {
    for (const [k, v] of Object.entries(obj.countByProject as Record<string, unknown>)) {
      if (k && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        countByProject[k] = Math.trunc(v)
      }
    }
  }

  const bucketSum = buckets.reduce((acc, b) => acc + b.count, 0)
  const rawTotal = typeof obj.totalCount === 'number' && Number.isFinite(obj.totalCount) ? Math.trunc(obj.totalCount) : bucketSum

  return {
    version: 1,
    totalCount: Math.max(0, bucketSum > 0 ? bucketSum : rawTotal),
    countByProject,
    buckets
  }
}

function effectiveDoneTime(task: Pick<TaskItem, 'completedAt' | 'updatedAt'>): number {
  return task.completedAt ?? task.updatedAt
}

function compareArchivedDesc(a: ArchivedTaskItem, b: ArchivedTaskItem): number {
  const timeDiff = effectiveDoneTime(b) - effectiveDoneTime(a)
  if (timeDiff !== 0) return timeDiff
  return b.archivedAt - a.archivedAt
}

export function normalizeArchivedTasks(raw: unknown): ArchivedTaskItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks)
      ? (raw as { tasks: unknown[] }).tasks
      : []

  const archivedAtById = new Map<string, number>()
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const obj = entry as Record<string, unknown>
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : ''
    if (!id) continue
    if (typeof obj.archivedAt === 'number' && Number.isFinite(obj.archivedAt)) {
      archivedAtById.set(id, obj.archivedAt)
    }
  }

  const normalized = normalizeStoredTasks(list)
  const result: ArchivedTaskItem[] = normalized.map((task) => ({
    ...task,
    status: 'done',
    pinned: false,
    completedAt: task.completedAt ?? task.updatedAt,
    archivedAt: archivedAtById.get(task.id) ?? task.completedAt ?? task.updatedAt
  }))
  result.sort(compareArchivedDesc)
  return result
}

export function partitionAutoArchivableDoneTasks(
  tasks: readonly TaskItem[],
  options: {
    now?: number
    maxAgeDays?: number
    maxDonePerProject?: number
  } = {}
): { activeTasks: TaskItem[]; toArchive: ArchivedTaskItem[] } {
  const now = options.now ?? Date.now()
  const maxAgeDays = options.maxAgeDays ?? AUTO_ARCHIVE_DAYS
  const maxDonePerProject = Math.max(0, options.maxDonePerProject ?? MAX_ACTIVE_DONE_PER_PROJECT)
  const maxAgeMs = maxAgeDays >= 0 ? maxAgeDays * MS_PER_DAY : Number.POSITIVE_INFINITY

  const doneByProject = new Map<string, TaskItem[]>()
  for (const task of tasks) {
    if (task.status !== 'done') continue
    const list = doneByProject.get(task.projectId)
    if (list) list.push(task)
    else doneByProject.set(task.projectId, [task])
  }

  if (doneByProject.size === 0) {
    return { activeTasks: [...tasks], toArchive: [] }
  }

  const archiveIds = new Set<string>()
  const affectedProjects = new Set<string>()

  for (const [projectId, doneList] of doneByProject) {
    doneList.sort((a, b) => {
      const timeDiff = effectiveDoneTime(b) - effectiveDoneTime(a)
      if (timeDiff !== 0) return timeDiff
      return a.order - b.order
    })

    let keptCount = 0
    for (const task of doneList) {
      const age = now - effectiveDoneTime(task)
      const expired = maxAgeMs !== Number.POSITIVE_INFINITY && age >= maxAgeMs
      if (expired || keptCount >= maxDonePerProject) {
        archiveIds.add(task.id)
        affectedProjects.add(projectId)
      } else {
        keptCount += 1
      }
    }
  }

  if (archiveIds.size === 0) {
    return { activeTasks: [...tasks], toArchive: [] }
  }

  const kept: TaskItem[] = []
  const toArchive: ArchivedTaskItem[] = []
  for (const task of tasks) {
    if (archiveIds.has(task.id)) {
      toArchive.push({
        ...task,
        status: 'done',
        pinned: false,
        completedAt: task.completedAt ?? task.updatedAt,
        archivedAt: now
      })
    } else {
      kept.push(task)
    }
  }

  let reindexed = kept
  for (const projectId of affectedProjects) {
    reindexed = reindexBucket(reindexed, projectId, 'done')
  }
  toArchive.sort(compareArchivedDesc)

  return {
    activeTasks: sortTasks(reindexed),
    toArchive
  }
}

export function mergeArchivedTasks(
  existing: readonly ArchivedTaskItem[],
  incoming: readonly ArchivedTaskItem[]
): ArchivedTaskItem[] {
  const byId = new Map<string, ArchivedTaskItem>()
  for (const item of existing) byId.set(item.id, item)
  for (const item of incoming) byId.set(item.id, item)
  return Array.from(byId.values()).sort(compareArchivedDesc)
}

export function restoreArchivedTask(
  activeTasks: readonly TaskItem[],
  archived: ArchivedTaskItem,
  options: { targetStatus?: 'todo' | 'done'; now?: number } = {}
): { task: TaskItem; tasks: TaskItem[] } {
  const now = options.now ?? Date.now()
  const targetStatus = options.targetStatus ?? 'todo'
  const withoutDup = activeTasks.filter((t) => t.id !== archived.id)

  const targetBucket = withoutDup
    .filter((t) => t.projectId === archived.projectId && t.status === targetStatus && (targetStatus !== 'todo' || !t.pinned))
    .sort((a, b) => a.order - b.order)
  const order = (targetBucket[0]?.order ?? 0) - 1

  const restored: TaskItem = {
    id: archived.id,
    projectId: archived.projectId,
    title: archived.title,
    prompt: archived.prompt,
    status: targetStatus,
    pinned: false,
    order,
    createdAt: archived.createdAt,
    updatedAt: now,
    startedAt: archived.startedAt ?? null,
    completedAt: targetStatus === 'done' ? archived.completedAt ?? now : null,
    launchConfig: archived.launchConfig ?? null,
    lastLaunch: archived.lastLaunch ?? null
  }

  const next = reindexBucket([...withoutDup, restored], restored.projectId, targetStatus)
  const saved = next.find((t) => t.id === restored.id) ?? restored
  return { task: saved, tasks: sortTasks(next) }
}

export function tokenizeSearchQuery(query: string | undefined): string[] {
  if (!query) return []
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
}

export function matchesArchiveQuery(task: ArchivedTaskItem, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true
  const haystack = [
    task.title,
    task.prompt,
    task.lastLaunch?.agent ?? '',
    task.lastLaunch?.model ?? '',
    task.launchConfig?.agent ?? '',
    task.launchConfig?.model ?? ''
  ]
    .join('\n')
    .toLowerCase()
  return tokens.every((tok) => haystack.includes(tok))
}
