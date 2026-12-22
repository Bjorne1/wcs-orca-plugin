import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  defaultCliRunner,
  getActiveWorktree,
  launchAgentChat,
  listAgentModels,
  listEnvironments,
  listInstalledAgents,
  showWorktreeInEnvironment,
  type ActiveWorktreeInfo,
  type CliRunner,
  type ResolvedWorktreeAddress
} from './orca-cli'
import {
  LAUNCH_DEFAULTS_KEY,
  TASK_STORAGE_KEY,
  UI_PREFS_KEY,
  clearDoneTasks,
  createTask,
  deleteTask,
  launchPromptText,
  normalizeLaunchDefaults,
  normalizeStoredTasks,
  normalizeUiPrefs,
  reorderTask,
  resolveEffectiveLaunchConfig,
  updateTask
} from './store'
import {
  INBOX_PROJECT_ID,
  type ActiveContext,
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

  const matchedWs =
    (rawId ? workspaces.find((w) => w.id === rawId) : undefined) ??
    (rawBareId ? workspaces.find((w) => stripSelectorPrefix(w.id) === rawBareId) : undefined) ??
    (rawInnerId && rawInnerId !== rawBareId
      ? workspaces.find((w) => splitRuntimeScopedId(w.id).innerId === rawInnerId)
      : undefined) ??
    (rawExtractedPath
      ? workspaces.find((w) => normalizePath(w.path) === normalizePath(rawExtractedPath))
      : undefined) ??
    workspaces.find((w) => {
      if (w.name !== rawContext.displayName) return false
      const wsBranch = normalizeBranch(w.branch)
      return !rawBranch || !wsBranch || wsBranch === rawBranch
    })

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

  async function readTasks(): Promise<TaskItem[]> {
    const raw = await orca.storage.get(TASK_STORAGE_KEY)
    return normalizeStoredTasks(raw)
  }

  async function writeTasks(tasks: TaskItem[]): Promise<void> {
    await orca.storage.set(TASK_STORAGE_KEY, {
      version: 1,
      tasks: tasks as unknown as import('orca/worker').JsonValue
    })
  }

  async function readLaunchDefaults(): Promise<LaunchDefaults> {
    return normalizeLaunchDefaults(await orca.storage.get(LAUNCH_DEFAULTS_KEY))
  }

  async function readUiPrefs(): Promise<UiPrefs> {
    return normalizeUiPrefs(await orca.storage.get(UI_PREFS_KEY))
  }

  const ENV_LIST_TTL_MS = 30_000
  const RESOLVED_ENV_HIT_TTL_MS = 5 * 60_000
  const RESOLVED_ENV_MISS_TTL_MS = 5_000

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
        return inFlight
      }
    }

    const probePromise = (async (): Promise<ResolvedWorktreeAddress | null> => {
      const envs = await getExternalEnvironments(Boolean(options.forceRefresh), options.signal)
      if (envs.length === 0) {
        resolvedEnvByWorkspace.set(cacheKey, { address: null, resolvedAt: Date.now() })
        return null
      }

      const results = await Promise.all(
        envs.map(async (env) => {
          for (const sel of selectors) {
            const found = await showWorktreeInEnvironment(env, sel, {
              runner: cliRunner,
              signal: options.signal
            })
            if (found) return found
          }
          return null
        })
      )

      const matched = results.find((r): r is ResolvedWorktreeAddress => r !== null) ?? null
      resolvedEnvByWorkspace.set(cacheKey, { address: matched, resolvedAt: Date.now() })
      return matched
    })()

    if (!options.forceRefresh) {
      inFlightEnvProbes.set(cacheKey, probePromise)
    }
    try {
      return await probePromise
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
  const cachedModels = new Map<string, ModelOption[]>()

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
      if (!cachedAgentsByEnv.has(envCacheKey) || refresh) {
        let fetched: InstalledAgent[]
        try {
          fetched = await listInstalledAgents(cliRunner, signal, { environment })
        } catch (err) {
          if (environment) {
            orca.log(
              `listInstalledAgents(${environment}) failed, falling back to local: ${
                err instanceof Error ? err.message : String(err)
              }`
            )
            fetched = await listInstalledAgents(cliRunner, signal)
          } else {
            throw err
          }
        }
        cachedAgentsByEnv.set(envCacheKey, fetched)
      }
      agents = cachedAgentsByEnv.get(envCacheKey) ?? []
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
      const cacheKey = `${selectedAgent}::${envCacheKey}::${worktreeSelector ?? 'host'}`
      if (!cachedModels.has(cacheKey) || refresh) {
        let fetched: ModelOption[]
        try {
          fetched = await listAgentModels(selectedAgent, {
            worktreeSelector,
            environment,
            runner: cliRunner,
            signal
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
                signal
              })
            } catch (envErr) {
              if (environment) {
                fetched = await listAgentModels(selectedAgent, {
                  runner: cliRunner,
                  signal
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
              signal
            })
          } else {
            throw err
          }
        }
        cachedModels.set(cacheKey, fetched)
      }
      models = cachedModels.get(cacheKey) ?? []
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

  async function broadcastContext(): Promise<void> {
    const { context, projects } = await resolveContextWithEnvironment()
    orca.panels.post('context.changed', { context, projects })
  }

  orca.events.on('workspace.changed', async () => {
    await broadcastContext()
  })
  orca.events.on('workspace.created', async () => {
    clearEnvironmentProbeCache()
    await broadcastContext()
  })
  orca.events.on('workspace.removed', async () => {
    clearEnvironmentProbeCache()
    await broadcastContext()
  })

  orca.panels.handle('board.get', async () => {
    const [{ context, projects }, tasks, launchDefaults, uiPrefs] = await Promise.all([
      resolveContextWithEnvironment(),
      readTasks(),
      readLaunchDefaults(),
      readUiPrefs()
    ])
    return { context, projects, tasks, launchDefaults, uiPrefs }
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
      orca.panels.post('board.changed', { tasks })
      return { task, tasks }
    })
  )

  orca.panels.handle('tasks.update', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const { task, tasks } = updateTask(current, input)
      await writeTasks(tasks)
      orca.panels.post('board.changed', { tasks })
      return { task, tasks }
    })
  )

  orca.panels.handle('tasks.delete', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const tasks = deleteTask(current, input.id)
      await writeTasks(tasks)
      orca.panels.post('board.changed', { tasks })
      return { tasks }
    })
  )

  orca.panels.handle('tasks.reorder', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const { task, tasks } = reorderTask(current, input)
      await writeTasks(tasks)
      orca.panels.post('board.changed', { tasks })
      return { task, tasks }
    })
  )

  orca.panels.handle('tasks.clearDone', (input) =>
    serialized(async () => {
      const current = await readTasks()
      const { removed, tasks } = clearDoneTasks(current, input.projectId)
      if (removed > 0) {
        await writeTasks(tasks)
        orca.panels.post('board.changed', { tasks })
      }
      return { removed, tasks }
    })
  )

  orca.panels.handle('launch.catalog', async (input, { signal }) => {
    return getLaunchCatalog(input?.agent, input?.refresh, signal)
  })

  orca.panels.handle('launch.saveDefaults', (input) =>
    serialized(async () => {
      const next = normalizeLaunchDefaults(input)
      await orca.storage.set(LAUNCH_DEFAULTS_KEY, next as unknown as import('orca/worker').JsonValue)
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
    let launched = await launchAgentChat(
      {
        agent,
        prompt,
        worktreeSelector,
        environment,
        model: model || undefined,
        effort: model && effort ? effort : undefined,
        focus: true
      },
      { runner: cliRunner, signal }
    )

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
        launched = await launchAgentChat(
          {
            agent,
            prompt,
            worktreeSelector: pathSelector,
            environment,
            model: model || undefined,
            effort: model && effort ? effort : undefined,
            focus: true
          },
          { runner: cliRunner, signal }
        )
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
        launched = await launchAgentChat(
          {
            agent,
            prompt,
            worktreeSelector,
            environment,
            model: model || undefined,
            effort: model && effort ? effort : undefined,
            focus: true
          },
          { runner: cliRunner, signal }
        )
      }
    }

    if (!launched.ok) {
      orca.log(
        `tasks.launch failed (${agent}, env=${environment ?? 'local'}, wt=${worktreeSelector}): ${launched.error ?? 'unknown error'}`
      )
      return {
        ok: false,
        error: launched.error || '启动 Chat 失败，可直接点击「复制」手动粘贴发送。'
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
      orca.panels.post('board.changed', { tasks: result.tasks })
      return result
    })

    return {
      ok: true,
      task: saved?.task,
      tasks: saved?.tasks,
      surface: launched.surface,
      sessionId: launched.sessionId
    }
  })
}
