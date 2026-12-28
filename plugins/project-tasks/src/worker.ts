import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  defaultCliRunner,
  getActiveWorktree,
  isChatSurfaceUnavailableError,
  isClientCannotRenderChatError,
  launchAgentChat,
  listAgentModels,
  listEnvironments,
  listInstalledAgents,
  showWorktreeInEnvironment,
  wslDistroFromEnvironment,
  type ActiveWorktreeInfo,
  type CliRunner,
  type LaunchChatResult,
  type LaunchSurface,
  type ResolvedWorktreeAddress
} from './orca-cli'
import {
  ARCHIVE_INDEX_KEY,
  DEFAULT_ARCHIVE_SEARCH_LIMIT,
  LAUNCH_DEFAULTS_KEY,
  MAX_ARCHIVE_SEARCH_LIMIT,
  TASK_STORAGE_KEY,
  UI_PREFS_KEY,
  archiveBucketKey,
  archiveMonthFromTimestamp,
  archiveSummaryFromIndex,
  clearDoneTasks,
  createTask,
  deleteTask,
  launchPromptText,
  matchesArchiveQuery,
  mergeArchivedTasks,
  normalizeArchiveIndex,
  normalizeArchivedTasks,
  normalizeLaunchDefaults,
  normalizeStoredTasks,
  normalizeUiPrefs,
  partitionAutoArchivableDoneTasks,
  reorderTask,
  resolveEffectiveLaunchConfig,
  restoreArchivedTask,
  tokenizeSearchQuery,
  updateTask
} from './store'
import {
  ALL_PROJECTS_ID,
  INBOX_PROJECT_ID,
  type ActiveContext,
  type ArchiveIndex,
  type ArchiveSummary,
  type ArchivedTaskItem,
  type InstalledAgent,
  type LaunchCatalog,
  type LaunchDefaults,
  type ModelOption,
  type ProjectSummary,
  type TaskItem,
  type UiPrefs
} from './types'
import './protocol'

let cliRunner: CliRunner = defaultCliRunner

export function setCliRunnerForTests(runner: CliRunner): void {
  cliRunner = runner
}

export function resetCliRunnerForTests(): void {
  cliRunner = defaultCliRunner
}

function normalizePath(p: string | null | undefined): string {
  if (!p) return ''
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function normalizeBranch(branch: string | null | undefined): string {
  if (!branch) return ''
  return branch.trim().replace(/^refs\/heads\//, '')
}

function stripSelectorPrefix(id: string | null | undefined): string {
  if (!id) return ''
  return id.trim().replace(/^(?:identity|id|folder|path):/, '')
}

function splitRuntimeScopedId(id: string | null | undefined): {
  hostId: string | null
  innerId: string
} {
  const bare = stripSelectorPrefix(id)
  if (!bare) return { hostId: null, innerId: '' }
  if (bare.startsWith('runtime:')) {
    const firstSep = bare.indexOf('::')
    if (firstSep > 'runtime:'.length) {
      return {
        hostId: bare.slice(0, firstSep),
        innerId: bare.slice(firstSep + 2)
      }
    }
  }
  return { hostId: null, innerId: bare }
}

function extractPathFromCompositeId(id: string | null | undefined): string | null {
  if (!id) return null
  const { innerId } = splitRuntimeScopedId(id)
  const idx = innerId.indexOf('::')
  if (idx < 0) return null
  const tail = innerId.slice(idx + 2).trim()
  if (!tail) return null
  return tail
}

export function environmentFromHostId(hostId: string | null | undefined): string | undefined {
  const trimmed = hostId?.trim()
  if (!trimmed || trimmed === 'local' || trimmed.startsWith('ssh:')) {
    return undefined
  }
  if (trimmed.startsWith('runtime:')) {
    const raw = trimmed.slice('runtime:'.length)
    if (!raw) return undefined
    try {
      const decoded = decodeURIComponent(raw).trim()
      return decoded && decoded !== 'local' ? decoded : undefined
    } catch {
      return raw
    }
  }
  if (trimmed.startsWith('wsl:') || trimmed.startsWith('relayed-wsl:')) {
    return trimmed
  }
  return undefined
}

export function encodeRuntimeHostId(environment: string): string {
  return `runtime:${encodeURIComponent(environment)}`
}

function pathMatchesProject(workspacePath: string, projectPath: string): boolean {
  const ws = normalizePath(workspacePath)
  const proj = normalizePath(projectPath)
  if (!ws || !proj) return false
  return ws === proj || ws.startsWith(`${proj}/`)
}

async function resolveProjectsAndContext(orca: OrcaWorkerApi): Promise<{
  context: ActiveContext
  projects: ProjectSummary[]
  matchedLocalWorkspace: boolean
}> {
  const [rawContext, rawWorkspaces, rawProjects] = await Promise.all([
    orca.host.call('workspace.readContext').catch(() => null),
    orca.host.call('workspace.list').catch(() => ({ workspaces: [], truncated: false })),
    orca.host.call('project.list').catch(() => ({ projects: [], truncated: false }))
  ])

  const projects: ProjectSummary[] = (rawProjects.projects ?? [])
    .filter((p) => !p.hidden)
    .map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path,
      kind: p.kind,
      hostId: p.hostId ?? null
    }))

  const projectById = new Map(projects.map((p) => [p.id, p]))
  const workspaces = rawWorkspaces.workspaces ?? []

  if (!rawContext) {
    return {
      context: {
        workspaceId: null,
        workspacePath: null,
        workspaceName: null,
        branch: null,
        projectId: null,
        projectName: null,
        hostId: null,
        workspaceKind: null
      },
      projects,
      matchedLocalWorkspace: false
    }
  }

  const rawId = rawContext.workspaceId?.trim() || ''
  const rawBareId = stripSelectorPrefix(rawId)
  const { hostId: scopedHostId, innerId: rawInnerId } = splitRuntimeScopedId(rawId)
  const rawExtractedPath = extractPathFromCompositeId(rawId)
  const rawBranch = normalizeBranch(rawContext.branch)

  const nameMatches =
    !rawId && rawContext.displayName
      ? workspaces.filter((w) => {
          if (w.name !== rawContext.displayName) return false
          const wsBranch = normalizeBranch(w.branch)
          return !rawBranch || !wsBranch || wsBranch === rawBranch
        })
      : []

  const matchedWs =
    (rawId ? workspaces.find((w) => w.id === rawId) : undefined) ??
    (rawBareId ? workspaces.find((w) => stripSelectorPrefix(w.id) === rawBareId) : undefined) ??
    (rawInnerId && rawInnerId !== rawBareId
      ? workspaces.find((w) => splitRuntimeScopedId(w.id).innerId === rawInnerId)
      : undefined) ??
    (rawExtractedPath
      ? workspaces.find((w) => normalizePath(w.path) === normalizePath(rawExtractedPath))
      : undefined) ??
    (nameMatches.length === 1 ? nameMatches[0] : undefined)

  const resolvedPath = matchedWs?.path ?? rawExtractedPath ?? null
  let projectId: string | null = null
  let projectName: string | null = null

  if (matchedWs?.projectId) {
    projectId = matchedWs.projectId
    projectName = projectById.get(matchedWs.projectId)?.name ?? matchedWs.project ?? matchedWs.name
    if (!projectById.has(projectId)) {
      projects.push({
        id: projectId,
        name: projectName,
        path: matchedWs.path,
        kind: matchedWs.kind === 'folder' ? 'folder' : 'git',
        hostId: matchedWs.hostId ?? null
      })
    }
  } else if (resolvedPath) {
    const byPath = projects.find((p) => pathMatchesProject(resolvedPath, p.path))
    if (byPath) {
      projectId = byPath.id
      projectName = byPath.name
    } else if (matchedWs) {
      projectId = matchedWs.id
      projectName = matchedWs.project ?? matchedWs.name
      projects.push({
        id: projectId,
        name: projectName,
        path: matchedWs.path,
        kind: matchedWs.kind === 'folder' ? 'folder' : 'git',
        hostId: matchedWs.hostId ?? null
      })
    } else if (rawId) {
      projectId = rawId
      projectName = rawContext.displayName
    }
  } else if (rawId) {
    projectId = rawId
    projectName = rawContext.displayName
  }

  const projectHostId = projectId ? projectById.get(projectId)?.hostId ?? null : null
  const matchedIdHostId = splitRuntimeScopedId(matchedWs?.id).hostId
  const matchedHostId =
    matchedWs?.hostId || projectHostId || scopedHostId || matchedIdHostId || null

  return {
    context: {
      workspaceId: matchedWs?.id ?? (rawId || null),
      workspacePath: resolvedPath,
      workspaceName: rawContext.displayName || matchedWs?.name || null,
      branch: rawContext.branch || matchedWs?.branch || null,
      projectId,
      projectName,
      hostId: matchedHostId,
      workspaceKind: matchedWs?.kind ?? null
    },
    projects,
    matchedLocalWorkspace: Boolean(matchedWs)
  }
}

export function worktreeSelectorFromContext(context: ActiveContext): string | undefined {
  const id = context.workspaceId?.trim()
  if (id) {
    if (id.startsWith('identity:') || id.startsWith('folder:') || id.startsWith('path:')) {
      return id
    }
    if (id.startsWith('wt2:')) {
      return `identity:${id}`
    }
    if (id.startsWith('id:')) {
      const inner = id.slice(3)
      if (!inner.startsWith('runtime:')) {
        return id
      }
    }
  }

  if (context.workspacePath?.trim()) {
    return `path:${context.workspacePath.trim()}`
  }

  if (id) {
    const { innerId } = splitRuntimeScopedId(id)
    if (innerId.startsWith('wt2:')) {
      return `identity:${innerId}`
    }
    if (innerId.includes('::')) {
      return `id:${innerId}`
    }
    if (context.workspaceKind === 'folder') {
      return `folder:${innerId}`
    }
  }

  return undefined
}

function candidateWorktreeSelectorsFromContext(context: ActiveContext): string[] {
  const candidates: string[] = []
  const add = (sel: string | undefined) => {
    const trimmed = sel?.trim()
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed)
    }
  }

  add(worktreeSelectorFromContext(context))
  if (context.workspacePath?.trim()) {
    add(`path:${context.workspacePath.trim()}`)
  }
  const id = context.workspaceId?.trim()
  if (id) {
    const { innerId } = splitRuntimeScopedId(id)
    if (innerId.startsWith('wt2:')) {
      add(`identity:${innerId}`)
    } else if (innerId.includes('::')) {
      add(`id:${innerId}`)
    } else if (context.workspaceKind === 'folder') {
      add(`folder:${innerId}`)
    }
  }
  return candidates
}

function worktreeSelectorFromActiveInfo(wt: ActiveWorktreeInfo | null): string | undefined {
  if (!wt) return undefined
  if (wt.identityKey) {
    return wt.identityKey.startsWith('identity:') ? wt.identityKey : `identity:${wt.identityKey}`
  }
  if (wt.id) {
    if (
      wt.id.startsWith('identity:') ||
      wt.id.startsWith('folder:') ||
      wt.id.startsWith('id:') ||
      wt.id.startsWith('path:')
    ) {
      return wt.id
    }
    if (wt.id.startsWith('wt2:')) {
      return `identity:${wt.id}`
    }
    if (wt.id.includes('::')) {
      return `id:${wt.id}`
    }
    return wt.id
  }
  if (wt.path) {
    return `path:${wt.path}`
  }
  return undefined
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  if (map.size > maxSize) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { code: 'cancelled' }))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(Object.assign(new Error('Aborted'), { code: 'cancelled' }))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

function countByProject(tasks: readonly { projectId: string }[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const t of tasks) {
    counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1)
  }
  return counts
}

export default function activate(orca: OrcaWorkerApi): void {
  let writeChain = Promise.resolve()

  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = writeChain.then(fn, fn)
    writeChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  let cachedTasks: TaskItem[] | null = null
  let cachedArchiveIndex: ArchiveIndex | null = null
  let cachedLaunchDefaults: LaunchDefaults | null = null
  let cachedUiPrefs: UiPrefs | null = null
  let boardRevision = 0
  let lastAutoArchiveCheckAt = 0

  const AUTO_ARCHIVE_CHECK_INTERVAL_MS = 60 * 60_000

  async function readTasks(): Promise<TaskItem[]> {
    if (cachedTasks !== null) {
      return cachedTasks
    }
    const raw = await orca.storage.get(TASK_STORAGE_KEY)
    const normalized = normalizeStoredTasks(raw)
    cachedTasks = normalized
    return normalized
  }

  async function writeTasks(tasks: TaskItem[]): Promise<void> {
    await orca.storage.set(TASK_STORAGE_KEY, {
      version: 1,
      tasks: tasks as unknown as import('orca/worker').JsonValue
    })
    cachedTasks = tasks
    boardRevision += 1
  }

  async function readArchiveIndex(): Promise<ArchiveIndex> {
    if (cachedArchiveIndex !== null) {
      return cachedArchiveIndex
    }
    const raw = await orca.storage.get(ARCHIVE_INDEX_KEY)
    const normalized = normalizeArchiveIndex(raw)
    cachedArchiveIndex = normalized
    return normalized
  }

  async function writeArchiveIndex(index: ArchiveIndex): Promise<void> {
    await orca.storage.set(
      ARCHIVE_INDEX_KEY,
      index as unknown as import('orca/worker').JsonValue
    )
    cachedArchiveIndex = index
  }

  async function readArchiveBucket(month: string): Promise<ArchivedTaskItem[]> {
    const raw = await orca.storage.get(archiveBucketKey(month))
    return normalizeArchivedTasks(raw)
  }

  async function writeArchiveBucket(month: string, tasks: ArchivedTaskItem[]): Promise<void> {
    const key = archiveBucketKey(month)
    if (tasks.length === 0) {
      await orca.storage.delete(key)
      return
    }
    await orca.storage.set(key, {
      version: 1,
      month,
      tasks: tasks as unknown as import('orca/worker').JsonValue
    })
  }

  async function readLaunchDefaults(): Promise<LaunchDefaults> {
    if (cachedLaunchDefaults !== null) {
      return cachedLaunchDefaults
    }
    const normalized = normalizeLaunchDefaults(await orca.storage.get(LAUNCH_DEFAULTS_KEY))
    cachedLaunchDefaults = normalized
    return normalized
  }

  async function readUiPrefs(): Promise<UiPrefs> {
    if (cachedUiPrefs !== null) {
      return cachedUiPrefs
    }
    const normalized = normalizeUiPrefs(await orca.storage.get(UI_PREFS_KEY))
    cachedUiPrefs = normalized
    return normalized
  }

  async function postBoardChanged(archiveSummary?: ArchiveSummary): Promise<void> {
    const summary = archiveSummary ?? archiveSummaryFromIndex(await readArchiveIndex())
    orca.panels.post('board.changed', {
      revision: boardRevision,
      archiveSummary: summary
    })
  }

  function applyProjectCountDelta(
    index: ArchiveIndex,
    beforeTasks: readonly { projectId: string }[],
    afterTasks: readonly { projectId: string }[]
  ): void {
    const beforeCounts = countByProject(beforeTasks)
    const afterCounts = countByProject(afterTasks)
    const projectIds = new Set<string>([...beforeCounts.keys(), ...afterCounts.keys()])
    for (const pid of projectIds) {
      const delta = (afterCounts.get(pid) ?? 0) - (beforeCounts.get(pid) ?? 0)
      if (delta === 0) continue
      const next = (index.countByProject[pid] ?? 0) + delta
      if (next > 0) {
        index.countByProject[pid] = next
      } else {
        delete index.countByProject[pid]
      }
    }
  }

  async function archiveTasksIntoBuckets(toArchive: readonly ArchivedTaskItem[]): Promise<ArchiveIndex> {
    const index = await readArchiveIndex()
    if (toArchive.length === 0) return index

    const byMonth = new Map<string, ArchivedTaskItem[]>()
    for (const item of toArchive) {
      const month = archiveMonthFromTimestamp(item.completedAt ?? item.archivedAt)
      const group = byMonth.get(month)
      if (group) group.push(item)
      else byMonth.set(month, [item])
    }

    const nextIndex: ArchiveIndex = {
      version: 1,
      totalCount: index.totalCount,
      countByProject: { ...index.countByProject },
      buckets: index.buckets.map((b) => ({ ...b }))
    }

    for (const [month, incoming] of byMonth) {
      const existing = await readArchiveBucket(month)
      const merged = mergeArchivedTasks(existing, incoming)
      await writeArchiveBucket(month, merged)

      applyProjectCountDelta(nextIndex, existing, merged)
      const bucketKey = archiveBucketKey(month)
      const existingMeta = nextIndex.buckets.find((b) => b.month === month)
      if (existingMeta) {
        existingMeta.count = merged.length
        existingMeta.key = bucketKey
      } else if (merged.length > 0) {
        nextIndex.buckets.push({ key: bucketKey, month, count: merged.length })
      }
    }

    nextIndex.buckets = nextIndex.buckets
      .filter((b) => b.count > 0)
      .sort((a, b) => b.month.localeCompare(a.month))
    nextIndex.totalCount = nextIndex.buckets.reduce((sum, b) => sum + b.count, 0)

    await writeArchiveIndex(nextIndex)
    return nextIndex
  }

  async function archiveDoneTasksInTransaction(
    tasks: readonly TaskItem[],
    options?: { now?: number; maxAgeDays?: number; maxDonePerProject?: number }
  ): Promise<{ archived: number; tasks: TaskItem[]; archiveSummary: ArchiveSummary }> {
    const { activeTasks, toArchive } = partitionAutoArchivableDoneTasks(tasks, options)
    lastAutoArchiveCheckAt = options?.now ?? Date.now()
    if (toArchive.length === 0) {
      const idx = await readArchiveIndex()
      return {
        archived: 0,
        tasks: tasks as TaskItem[],
        archiveSummary: archiveSummaryFromIndex(idx)
      }
    }
    // Persist archived buckets first so a mid-flight failure never loses completed tasks.
    const nextIndex = await archiveTasksIntoBuckets(toArchive)
    return {
      archived: toArchive.length,
      tasks: activeTasks,
      archiveSummary: archiveSummaryFromIndex(nextIndex)
    }
  }

  const ENV_LIST_TTL_MS = 30_000
  const RESOLVED_ENV_HIT_TTL_MS = 5 * 60_000
  const RESOLVED_ENV_MISS_TTL_MS = 5_000
  const MAX_CACHED_ENV_PROBES = 128
  const MAX_CACHED_MODELS = 64

  let cachedEnvironments: { values: string[]; fetchedAt: number } | null = null
  const resolvedEnvByWorkspace = new Map<
    string,
    { address: ResolvedWorktreeAddress | null; resolvedAt: number }
  >()
  const inFlightEnvProbes = new Map<string, Promise<ResolvedWorktreeAddress | null>>()

  function clearEnvironmentProbeCache(): void {
    cachedEnvironments = null
    resolvedEnvByWorkspace.clear()
  }

  async function getExternalEnvironments(
    forceRefresh: boolean,
    signal?: AbortSignal
  ): Promise<string[]> {
    const now = Date.now()
    if (!forceRefresh && cachedEnvironments && now - cachedEnvironments.fetchedAt < ENV_LIST_TTL_MS) {
      return cachedEnvironments.values
    }
    const values = await listEnvironments({ runner: cliRunner, signal })
    cachedEnvironments = { values, fetchedAt: Date.now() }
    return values
  }

  async function probeExternalEnvironment(
    context: ActiveContext,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<ResolvedWorktreeAddress | null> {
    const selectors = candidateWorktreeSelectorsFromContext(context)
    if (selectors.length === 0) return null

    const cacheKey = context.workspaceId?.trim() || context.workspacePath?.trim() || selectors[0]
    const now = Date.now()
    if (!options.forceRefresh) {
      const cached = resolvedEnvByWorkspace.get(cacheKey)
      if (cached) {
        const ttl = cached.address ? RESOLVED_ENV_HIT_TTL_MS : RESOLVED_ENV_MISS_TTL_MS
        if (now - cached.resolvedAt < ttl) {
          return cached.address
        }
      }
      const inFlight = inFlightEnvProbes.get(cacheKey)
      if (inFlight) {
        return awaitWithSignal(inFlight, options.signal)
      }
    }

    const probePromise = (async (): Promise<ResolvedWorktreeAddress | null> => {
      const envs = await getExternalEnvironments(Boolean(options.forceRefresh), options.signal)
      if (envs.length === 0) {
        setBoundedMap(
          resolvedEnvByWorkspace,
          cacheKey,
          { address: null, resolvedAt: Date.now() },
          MAX_CACHED_ENV_PROBES
        )
        return null
      }

      // Short-circuit as soon as any environment resolves, aborting slower probes.
      const probeController = new AbortController()
      const onCallerAbort = () => probeController.abort()
      if (options.signal) {
        if (options.signal.aborted) {
          probeController.abort()
        } else {
          options.signal.addEventListener('abort', onCallerAbort, { once: true })
        }
      }

      const matched = await new Promise<ResolvedWorktreeAddress | null>((resolve) => {
        let settled = false
        let remaining = envs.length

        for (const env of envs) {
          void (async () => {
            try {
              for (const sel of selectors) {
                if (settled || probeController.signal.aborted) return null
                const found = await showWorktreeInEnvironment(env, sel, {
                  runner: cliRunner,
                  signal: probeController.signal
                })
                if (found) return found
              }
              return null
            } catch {
              return null
            }
          })().then((found) => {
            if (settled) return
            if (found) {
              settled = true
              probeController.abort()
              resolve(found)
              return
            }
            remaining -= 1
            if (remaining === 0) {
              settled = true
              resolve(null)
            }
          })
        }
      }).finally(() => {
        if (options.signal) {
          options.signal.removeEventListener('abort', onCallerAbort)
        }
      })

      setBoundedMap(
        resolvedEnvByWorkspace,
        cacheKey,
        { address: matched, resolvedAt: Date.now() },
        MAX_CACHED_ENV_PROBES
      )
      return matched
    })()

    if (!options.forceRefresh) {
      inFlightEnvProbes.set(cacheKey, probePromise)
    }
    try {
      return await awaitWithSignal(probePromise, options.signal)
    } finally {
      if (inFlightEnvProbes.get(cacheKey) === probePromise) {
        inFlightEnvProbes.delete(cacheKey)
      }
    }
  }

  async function resolveContextWithEnvironment(
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<{
    context: ActiveContext
    projects: ProjectSummary[]
    resolvedWorktreeSelector?: string
  }> {
    const { context, projects, matchedLocalWorkspace } = await resolveProjectsAndContext(orca)
    if (
      !matchedLocalWorkspace &&
      !context.hostId &&
      (context.workspaceId || context.workspacePath)
    ) {
      const resolved = await probeExternalEnvironment(context, options)
      if (resolved) {
        return {
          context: {
            ...context,
            hostId: encodeRuntimeHostId(resolved.environment)
          },
          projects,
          resolvedWorktreeSelector: resolved.worktreeSelector
        }
      }
    }
    return { context, projects }
  }

  const cachedAgentsByEnv = new Map<string, InstalledAgent[]>()
  const inFlightAgentsByEnv = new Map<string, Promise<InstalledAgent[]>>()
  const cachedModels = new Map<string, ModelOption[]>()
  const inFlightModels = new Map<string, Promise<ModelOption[]>>()

  async function fetchInstalledAgents(
    envCacheKey: string,
    environment: string | undefined,
    refresh: boolean,
    signal?: AbortSignal
  ): Promise<InstalledAgent[]> {
    if (!refresh) {
      const cached = cachedAgentsByEnv.get(envCacheKey)
      if (cached) return cached
      const inFlight = inFlightAgentsByEnv.get(envCacheKey)
      if (inFlight) return awaitWithSignal(inFlight, signal)
    }

    const fetchPromise = (async () => {
      let fetched: InstalledAgent[]
      try {
        fetched = await listInstalledAgents(cliRunner, refresh ? signal : undefined, { environment })
      } catch (err) {
        if (environment) {
          orca.log(
            `listInstalledAgents(${environment}) failed, falling back to local: ${
              err instanceof Error ? err.message : String(err)
            }`
          )
          fetched = await listInstalledAgents(cliRunner, refresh ? signal : undefined)
        } else {
          throw err
        }
      }
      cachedAgentsByEnv.set(envCacheKey, fetched)
      return fetched
    })()

    if (!refresh) {
      inFlightAgentsByEnv.set(envCacheKey, fetchPromise)
    }
    try {
      return await awaitWithSignal(fetchPromise, signal)
    } finally {
      if (inFlightAgentsByEnv.get(envCacheKey) === fetchPromise) {
        inFlightAgentsByEnv.delete(envCacheKey)
      }
    }
  }

  async function fetchAgentModels(
    selectedAgent: string,
    envCacheKey: string,
    environment: string | undefined,
    worktreeSelector: string | undefined,
    refresh: boolean,
    signal?: AbortSignal
  ): Promise<ModelOption[]> {
    const cacheKey = `${selectedAgent}::${envCacheKey}::${worktreeSelector ?? 'host'}`
    if (!refresh) {
      const cached = cachedModels.get(cacheKey)
      if (cached) return cached
      const inFlight = inFlightModels.get(cacheKey)
      if (inFlight) return awaitWithSignal(inFlight, signal)
    }

    const fetchPromise = (async () => {
      const reqSignal = refresh ? signal : undefined
      let fetched: ModelOption[]
      try {
        fetched = await listAgentModels(selectedAgent, {
          worktreeSelector,
          environment,
          runner: cliRunner,
          signal: reqSignal
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (worktreeSelector && /selector_not_found|worktree|not found/i.test(msg)) {
          orca.log(
            `listAgentModels(${selectedAgent}, env=${envCacheKey}, wt=${worktreeSelector}) failed (${msg}), retrying without --worktree`
          )
          try {
            fetched = await listAgentModels(selectedAgent, {
              environment,
              runner: cliRunner,
              signal: reqSignal
            })
          } catch (envErr) {
            if (environment) {
              fetched = await listAgentModels(selectedAgent, {
                runner: cliRunner,
                signal: reqSignal
              })
            } else {
              throw envErr
            }
          }
        } else if (environment) {
          orca.log(
            `listAgentModels(${selectedAgent}, env=${envCacheKey}) failed (${msg}), retrying on local host`
          )
          fetched = await listAgentModels(selectedAgent, {
            runner: cliRunner,
            signal: reqSignal
          })
        } else {
          throw err
        }
      }
      setBoundedMap(cachedModels, cacheKey, fetched, MAX_CACHED_MODELS)
      return fetched
    })()

    if (!refresh) {
      inFlightModels.set(cacheKey, fetchPromise)
    }
    try {
      return await awaitWithSignal(fetchPromise, signal)
    } finally {
      if (inFlightModels.get(cacheKey) === fetchPromise) {
        inFlightModels.delete(cacheKey)
      }
    }
  }

  async function getLaunchCatalog(
    requestedAgent?: string,
    refresh?: boolean,
    signal?: AbortSignal
  ): Promise<LaunchCatalog> {
    const [defaults, { context, resolvedWorktreeSelector }] = await Promise.all([
      readLaunchDefaults(),
      resolveContextWithEnvironment({ forceRefresh: Boolean(refresh), signal })
    ])
    const environment = environmentFromHostId(context.hostId)
    const envCacheKey = environment ?? 'local'

    let agents: InstalledAgent[]
    try {
      agents = await fetchInstalledAgents(envCacheKey, environment, Boolean(refresh), signal)
    } catch (err) {
      return {
        available: false,
        error: err instanceof Error ? err.message : String(err),
        agents: [],
        selectedAgent: requestedAgent || defaults.agent || '',
        models: [],
        modelsError: null
      }
    }

    const fallbackAgent =
      agents.find((a) => a.isDefault)?.id ?? agents[0]?.id ?? ''
    const selectedAgent =
      (requestedAgent && agents.some((a) => a.id === requestedAgent) ? requestedAgent : '') ||
      (defaults.agent && agents.some((a) => a.id === defaults.agent) ? defaults.agent : '') ||
      fallbackAgent

    if (!selectedAgent) {
      return {
        available: true,
        error: null,
        agents,
        selectedAgent: '',
        models: [],
        modelsError: null
      }
    }

    let models: ModelOption[] = []
    let modelsError: string | null = null
    try {
      const worktreeSelector = resolvedWorktreeSelector ?? worktreeSelectorFromContext(context)
      models = await fetchAgentModels(
        selectedAgent,
        envCacheKey,
        environment,
        worktreeSelector,
        Boolean(refresh),
        signal
      )
    } catch (err) {
      modelsError = err instanceof Error ? err.message : String(err)
    }

    return {
      available: true,
      error: null,
      agents,
      selectedAgent,
      models,
      modelsError
    }
  }

  let lastWorkspaceFingerprint: string | null = null
  let contextBroadcastSeq = 0
  let inFlightContextBroadcast: Promise<void> | null = null
  let pendingContextRebroadcast = false

  function workspaceEventFingerprint(
    payload?: { context?: { workspaceId?: string; branch?: string; displayName?: string } | null } | null
  ): string | null {
    if (!payload || !('context' in payload)) return null
    const ctx = payload.context
    if (!ctx) return 'null'
    return `${ctx.workspaceId ?? ''}|${ctx.branch ?? ''}|${ctx.displayName ?? ''}`
  }

  async function runContextBroadcast(): Promise<void> {
    const seq = ++contextBroadcastSeq
    const { context, projects } = await resolveContextWithEnvironment()
    if (seq !== contextBroadcastSeq) {
      return
    }
    orca.panels.post('context.changed', { context, projects })
  }

  async function broadcastContext(): Promise<void> {
    if (inFlightContextBroadcast) {
      pendingContextRebroadcast = true
      await inFlightContextBroadcast
      return
    }
    const loop = (async () => {
      do {
        pendingContextRebroadcast = false
        await runContextBroadcast()
      } while (pendingContextRebroadcast)
    })()
    inFlightContextBroadcast = loop
    try {
      await loop
    } finally {
      if (inFlightContextBroadcast === loop) {
        inFlightContextBroadcast = null
      }
    }
  }

  orca.events.on('workspace.changed', async (payload) => {
    const fp = workspaceEventFingerprint(payload)
    // `workspace.changed` also fires when terminals open/close/rename in the same workspace;
    // skip redundant host queries and broadcasts when workspace identity is unchanged.
    if (fp !== null && lastWorkspaceFingerprint !== null && fp === lastWorkspaceFingerprint) {
      return
    }
    if (fp !== null) {
      lastWorkspaceFingerprint = fp
    }
    await broadcastContext()
  })
  orca.events.on('workspace.created', async () => {
    lastWorkspaceFingerprint = null
    clearEnvironmentProbeCache()
    await broadcastContext()
  })
  orca.events.on('workspace.removed', async () => {
    lastWorkspaceFingerprint = null
    clearEnvironmentProbeCache()
    await broadcastContext()
  })

  orca.panels.handle('board.get', async () => {
    const now = Date.now()
    const shouldCheckArchive =
      lastAutoArchiveCheckAt === 0 || now - lastAutoArchiveCheckAt >= AUTO_ARCHIVE_CHECK_INTERVAL_MS

    const [{ context, projects }, tasksResult, launchDefaults, uiPrefs] = await Promise.all([
      resolveContextWithEnvironment(),
      shouldCheckArchive
        ? serialized(async () => {
            const current = await readTasks()
            const archived = await archiveDoneTasksInTransaction(current, { now })
            if (archived.archived > 0) {
              await writeTasks(archived.tasks)
              await postBoardChanged(archived.archiveSummary)
            }
            return archived
          })
        : Promise.all([readTasks(), readArchiveIndex()]).then(([tasks, idx]) => ({
            archived: 0,
            tasks,
            archiveSummary: archiveSummaryFromIndex(idx)
          })),
      readLaunchDefaults(),
      readUiPrefs()
    ])
    return {
      context,
      projects,
      tasks: tasksResult.tasks,
      launchDefaults,
      uiPrefs,
      revision: boardRevision,
      archiveSummary: tasksResult.archiveSummary
    }
  })

  orca.panels.handle('tasks.create', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const projectId = input.projectId?.trim() || INBOX_PROJECT_ID
      const { task, tasks } = createTask(current, {
        id: randomUUID(),
        projectId,
        title: input.title,
        prompt: input.prompt,
        placement: input.placement,
        launchConfig: input.launchConfig
      })
      await writeTasks(tasks)
      await postBoardChanged()
      return { task, tasks, revision: boardRevision }
    })
  )

  orca.panels.handle('tasks.update', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const updated = updateTask(current, input)
      let finalTasks = updated.tasks
      let archivedCount = 0
      let archiveSummary: ArchiveSummary | undefined

      if (updated.task.status === 'done') {
        const archived = await archiveDoneTasksInTransaction(finalTasks)
        archivedCount = archived.archived
        archiveSummary = archived.archiveSummary
        finalTasks = archived.tasks
      }

      await writeTasks(finalTasks)
      await postBoardChanged(archiveSummary)
      return {
        task: updated.task,
        tasks: finalTasks,
        revision: boardRevision,
        ...(archivedCount > 0 ? { archivedCount } : {}),
        ...(archiveSummary ? { archiveSummary } : {})
      }
    })
  )

  orca.panels.handle('tasks.delete', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const tasks = deleteTask(current, input.id)
      await writeTasks(tasks)
      await postBoardChanged()
      return { tasks, revision: boardRevision }
    })
  )

  orca.panels.handle('tasks.reorder', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const reordered = reorderTask(current, input)
      let finalTasks = reordered.tasks
      let archivedCount = 0
      let archiveSummary: ArchiveSummary | undefined

      if (reordered.task.status === 'done') {
        const archived = await archiveDoneTasksInTransaction(finalTasks)
        archivedCount = archived.archived
        archiveSummary = archived.archiveSummary
        finalTasks = archived.tasks
      }

      await writeTasks(finalTasks)
      await postBoardChanged(archiveSummary)
      return {
        task: reordered.task,
        tasks: finalTasks,
        revision: boardRevision,
        ...(archivedCount > 0 ? { archivedCount } : {}),
        ...(archiveSummary ? { archiveSummary } : {})
      }
    })
  )

  orca.panels.handle('tasks.clearDone', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const { removed, tasks } = clearDoneTasks(current, input.projectId)
      if (removed > 0) {
        await writeTasks(tasks)
        await postBoardChanged()
      }
      return { removed, tasks, revision: boardRevision }
    })
  )

  orca.panels.handle('archive.run', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const result = await archiveDoneTasksInTransaction(current, {
        maxAgeDays: input?.maxAgeDays,
        maxDonePerProject: input?.maxDonePerProject
      })
      if (result.archived > 0) {
        await writeTasks(result.tasks)
        await postBoardChanged(result.archiveSummary)
      }
      return {
        archived: result.archived,
        tasks: result.tasks,
        revision: boardRevision,
        archiveSummary: result.archiveSummary
      }
    })
  )

  orca.panels.handle('archive.search', async (input) => {
    const index = await readArchiveIndex()
    const projectFilter =
      input?.projectId && input.projectId !== ALL_PROJECTS_ID ? input.projectId.trim() : null
    const totalArchived = projectFilter
      ? index.countByProject[projectFilter] ?? 0
      : index.totalCount

    const limit = Math.max(
      1,
      Math.min(MAX_ARCHIVE_SEARCH_LIMIT, Math.trunc(input?.limit ?? DEFAULT_ARCHIVE_SEARCH_LIMIT))
    )
    const offset = Math.max(0, Math.trunc(input?.offset ?? 0))

    if (totalArchived === 0 || index.buckets.length === 0) {
      return { items: [], totalMatched: 0, hasMore: false, totalArchived: 0 }
    }

    const tokens = tokenizeSearchQuery(input?.query)
    const targetCollect = offset + limit + 1
    const matched: ArchivedTaskItem[] = []

    for (const bucketMeta of index.buckets) {
      if (matched.length >= targetCollect) break
      const bucketTasks = await readArchiveBucket(bucketMeta.month)
      for (const item of bucketTasks) {
        if (projectFilter && item.projectId !== projectFilter) continue
        if (!matchesArchiveQuery(item, tokens)) continue
        matched.push(item)
        if (matched.length >= targetCollect) break
      }
    }

    const hasMore = matched.length > offset + limit
    const items = matched.slice(offset, offset + limit)
    const totalMatched = tokens.length === 0 ? totalArchived : hasMore ? matched.length - 1 : matched.length
    return {
      items,
      totalMatched,
      hasMore,
      totalArchived
    }
  })

  orca.panels.handle('archive.restore', (input) =>
    serialized(async () => {
      const index = await readArchiveIndex()
      const candidateMonths = input.month
        ? [input.month, ...index.buckets.map((b) => b.month).filter((m) => m !== input.month)]
        : index.buckets.map((b) => b.month)

      let foundMonth: string | null = null
      let foundTask: ArchivedTaskItem | null = null
      let foundBucketTasks: ArchivedTaskItem[] = []

      for (const month of candidateMonths) {
        const bucketTasks = await readArchiveBucket(month)
        const target = bucketTasks.find((t) => t.id === input.id)
        if (target) {
          foundMonth = month
          foundTask = target
          foundBucketTasks = bucketTasks
          break
        }
      }

      if (!foundTask || !foundMonth) {
        throw Object.assign(new Error('归档记录不存在'), { code: 'invalid_params' })
      }

      const remainingBucket = foundBucketTasks.filter((t) => t.id !== foundTask.id)
      await writeArchiveBucket(foundMonth, remainingBucket)

      const nextIndex: ArchiveIndex = {
        version: 1,
        totalCount: index.totalCount,
        countByProject: { ...index.countByProject },
        buckets: index.buckets.map((b) => ({ ...b }))
      }
      applyProjectCountDelta(nextIndex, foundBucketTasks, remainingBucket)
      const meta = nextIndex.buckets.find((b) => b.month === foundMonth)
      if (meta) meta.count = remainingBucket.length
      nextIndex.buckets = nextIndex.buckets.filter((b) => b.count > 0)
      nextIndex.totalCount = nextIndex.buckets.reduce((sum, b) => sum + b.count, 0)
      await writeArchiveIndex(nextIndex)

      const currentActive = await readTasks()
      const restored = restoreArchivedTask(currentActive, foundTask, {
        targetStatus: input.targetStatus ?? 'todo'
      })
      await writeTasks(restored.tasks)
      const summary = archiveSummaryFromIndex(nextIndex)
      await postBoardChanged(summary)

      return {
        task: restored.task,
        tasks: restored.tasks,
        revision: boardRevision,
        archiveSummary: summary
      }
    })
  )

  orca.panels.handle('archive.delete', (input) =>
    serialized(async () => {
      const index = await readArchiveIndex()
      const candidateMonths = input.month
        ? [input.month, ...index.buckets.map((b) => b.month).filter((m) => m !== input.month)]
        : index.buckets.map((b) => b.month)

      for (const month of candidateMonths) {
        const bucketTasks = await readArchiveBucket(month)
        if (!bucketTasks.some((t) => t.id === input.id)) continue

        const remaining = bucketTasks.filter((t) => t.id !== input.id)
        await writeArchiveBucket(month, remaining)

        const nextIndex: ArchiveIndex = {
          version: 1,
          totalCount: index.totalCount,
          countByProject: { ...index.countByProject },
          buckets: index.buckets.map((b) => ({ ...b }))
        }
        applyProjectCountDelta(nextIndex, bucketTasks, remaining)
        const meta = nextIndex.buckets.find((b) => b.month === month)
        if (meta) meta.count = remaining.length
        nextIndex.buckets = nextIndex.buckets.filter((b) => b.count > 0)
        nextIndex.totalCount = nextIndex.buckets.reduce((sum, b) => sum + b.count, 0)
        await writeArchiveIndex(nextIndex)

        boardRevision += 1
        const summary = archiveSummaryFromIndex(nextIndex)
        await postBoardChanged(summary)
        return { removed: true, revision: boardRevision, archiveSummary: summary }
      }

      return {
        removed: false,
        revision: boardRevision,
        archiveSummary: archiveSummaryFromIndex(index)
      }
    })
  )

  orca.panels.handle('launch.catalog', async (input, { signal }) => {
    return getLaunchCatalog(input?.agent, input?.refresh, signal)
  })

  orca.panels.handle('launch.saveDefaults', (input) =>
    serialized(async () => {
      const next = normalizeLaunchDefaults(input)
      await orca.storage.set(LAUNCH_DEFAULTS_KEY, next as unknown as import('orca/worker').JsonValue)
      cachedLaunchDefaults = next
      orca.panels.post('launchDefaults.changed', next)
      return next
    })
  )

  orca.panels.handle('ui.savePrefs', (input) =>
    serialized(async () => {
      const current = await readUiPrefs()
      const next = normalizeUiPrefs({
        filter: input.filter ?? current.filter,
        collapsed: {
          ...current.collapsed,
          ...(input.collapsed ?? {})
        },
        composerLaunch:
          'composerLaunch' in input ? input.composerLaunch : current.composerLaunch ?? null,
        composerHeight:
          'composerHeight' in input ? input.composerHeight : current.composerHeight ?? null
      })
      await orca.storage.set(UI_PREFS_KEY, next as unknown as import('orca/worker').JsonValue)
      cachedUiPrefs = next
      orca.panels.post('uiPrefs.changed', next)
      return next
    })
  )

  orca.panels.handle('tasks.launch', async (input, { signal }) => {
    const [tasks, defaults, { context, resolvedWorktreeSelector }] = await Promise.all([
      readTasks(),
      readLaunchDefaults(),
      resolveContextWithEnvironment({ signal })
    ])
    const task = tasks.find((t) => t.id === input.id)
    if (!task) {
      return { ok: false, error: '找不到该任务，可能已被删除。' }
    }
    const prompt = launchPromptText(task)
    if (!prompt) {
      return { ok: false, error: '任务提示词为空，无法启动。' }
    }

    const resolvedConfig = resolveEffectiveLaunchConfig(task.launchConfig, defaults, {
      agent: input.agent,
      model: input.model,
      effort: input.effort
    })
    let agent = resolvedConfig.agent
    let model = resolvedConfig.model
    const effort = resolvedConfig.effort

    if (!agent || (effort && !model)) {
      const catalog = await getLaunchCatalog(agent || undefined, false, signal)
      if (!agent) {
        agent = catalog.selectedAgent
      }
      // `orca agent launch` requires `--model` whenever `--effort` is passed.
      if (effort && !model) {
        const defaultModel = catalog.models.find((m) => m.isDefault) ?? catalog.models[0]
        if (defaultModel) {
          model = defaultModel.id
        }
      }
    }

    if (!agent) {
      return {
        ok: false,
        error: '未检测到可用的本地 Agent，请先确认已安装 Claude/Codex，或直接使用「复制」按钮。'
      }
    }

    let environment = environmentFromHostId(context.hostId)
    let worktreeSelector = resolvedWorktreeSelector ?? worktreeSelectorFromContext(context)
    if (!worktreeSelector && !environment) {
      const activeWt = await getActiveWorktree({ runner: cliRunner, signal })
      worktreeSelector = worktreeSelectorFromActiveInfo(activeWt)
    }
    if (!worktreeSelector) {
      orca.log(
        `tasks.launch: no worktree selector (workspaceId=${context.workspaceId ?? 'null'}, hostId=${context.hostId ?? 'null'}, hasPath=${Boolean(context.workspacePath)})`
      )
      return {
        ok: false,
        error: '当前没有聚焦的工作区，请先点选一个项目工作区后再启动，或直接点击「复制」。'
      }
    }
    const requestedSurface: LaunchSurface = input.surface === 'terminal' ? 'terminal' : 'chat'

    const runLaunch = async (
      targetEnv: string | undefined,
      targetSelector: string
    ): Promise<LaunchChatResult> => {
      const primary = await launchAgentChat(
        {
          agent,
          prompt,
          worktreeSelector: targetSelector,
          environment: targetEnv,
          model: model || undefined,
          effort: model && effort ? effort : undefined,
          surface: requestedSurface,
          focus: true
        },
        { runner: cliRunner, signal }
      )
      if (primary.ok || requestedSurface !== 'chat' || !isClientCannotRenderChatError(primary)) {
        return primary
      }

      // Work around Orca CLI omitting registered-agent chat capabilities on paired/WSL WebSocket
      // `agent.launch` calls: invoke the WSL distro's own local CLI over its Unix socket instead.
      const wslDistro = wslDistroFromEnvironment(targetEnv)
      if (!wslDistro) {
        return primary
      }
      orca.log(
        `tasks.launch: chat refused over ${targetEnv} for ${agent} (${primary.error ?? 'unknown'}), retrying via WSL local CLI (distro=${wslDistro})`
      )
      const viaWsl = await launchAgentChat(
        {
          agent,
          prompt,
          worktreeSelector: targetSelector,
          environment: targetEnv,
          viaWslLocalCli: true,
          model: model || undefined,
          effort: model && effort ? effort : undefined,
          surface: 'chat',
          focus: true
        },
        { runner: cliRunner, signal }
      )
      if (viaWsl.ok) {
        return viaWsl
      }
      orca.log(
        `tasks.launch: WSL local CLI chat retry failed (${agent}, distro=${wslDistro}): ${viaWsl.error ?? 'unknown error'}`
      )
      return isChatSurfaceUnavailableError(viaWsl) ? viaWsl : primary
    }

    let launched = await runLaunch(environment, worktreeSelector)

    if (
      !launched.ok &&
      launched.error &&
      /selector_not_found/i.test(launched.error) &&
      context.workspacePath?.trim()
    ) {
      const pathSelector = `path:${context.workspacePath.trim()}`
      if (pathSelector !== worktreeSelector) {
        orca.log(
          `tasks.launch: selector_not_found for ${worktreeSelector}, retrying with ${pathSelector}`
        )
        launched = await runLaunch(environment, pathSelector)
      }
    }

    if (!launched.ok && launched.error && /selector_not_found/i.test(launched.error)) {
      const reprobed = await probeExternalEnvironment(context, { forceRefresh: true, signal })
      if (
        reprobed &&
        (reprobed.environment !== environment || reprobed.worktreeSelector !== worktreeSelector)
      ) {
        orca.log(
          `tasks.launch: selector_not_found on env=${environment ?? 'local'}, retrying on env=${reprobed.environment} wt=${reprobed.worktreeSelector}`
        )
        environment = reprobed.environment
        worktreeSelector = reprobed.worktreeSelector
        launched = await runLaunch(environment, worktreeSelector)
      }
    }

    if (!launched.ok) {
      orca.log(
        `tasks.launch failed (${agent}, surface=${requestedSurface}, env=${environment ?? 'local'}, wt=${worktreeSelector}): ${launched.error ?? 'unknown error'}`
      )
      if (requestedSurface === 'chat' && isChatSurfaceUnavailableError(launched)) {
        return {
          ok: false,
          error: launched.error || '当前无法以 Chat 方式启动该 Agent，可改为在终端中启动。',
          canFallbackToTerminal: true,
          fallbackAgent: agent
        }
      }
      return {
        ok: false,
        error:
          launched.error ||
          (requestedSurface === 'terminal'
            ? '启动终端失败，可直接点击「复制」手动粘贴发送。'
            : '启动 Chat 失败，可直接点击「复制」手动粘贴发送。')
      }
    }

    const saved = await serialized(async () => {
      const latest = await readTasks()
      const currentTask = latest.find((t) => t.id === input.id)
      if (!currentTask) return null
      const result = updateTask(latest, {
        id: currentTask.id,
        status: 'doing',
        lastLaunch: {
          agent,
          model: model || null,
          effort: model && effort ? effort : null,
          at: Date.now(),
          surface: launched.surface,
          sessionId: launched.sessionId
        }
      })
      await writeTasks(result.tasks)
      await postBoardChanged()
      return result
    })

    return {
      ok: true,
      ...(saved ? { task: saved.task, tasks: saved.tasks } : {}),
      revision: boardRevision,
      surface: launched.surface,
      sessionId: launched.sessionId
    }
  })
}
