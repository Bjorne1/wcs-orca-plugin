import {
  ALL_PROJECTS_ID,
  DEFAULT_LAUNCH_DEFAULTS,
  DEFAULT_UI_PREFS,
  EMPTY_ARCHIVE_SUMMARY,
  INBOX_PROJECT_ID,
  type ActiveContext,
  type ArchiveSummary,
  type ArchivedTaskItem,
  type InstalledAgent,
  type LaunchConfig,
  type LaunchDefaults,
  type ModelOption,
  type ProjectSummary,
  type StatusFilter,
  type TaskItem,
  type TaskStatus,
  type UiPrefs
} from './types'
import {
  MAX_COMPOSER_HEIGHT,
  MIN_COMPOSER_HEIGHT,
  displayTitle,
  resolveEffectiveLaunchConfig
} from './store'
import './protocol'

const STATUS_META: Record<TaskStatus, { label: string; empty: string }> = {
  todo: { label: '待办', empty: '还没有待办提示词，在上方写一条吧' },
  doing: { label: '进行中', empty: '暂无进行中的任务' },
  done: { label: '已完成', empty: '还没有已完成的任务' }
}

const SECTION_ORDER: readonly TaskStatus[] = ['todo', 'doing', 'done']
const DEFAULT_COMPOSER_HEIGHT = 88
const ARCHIVE_PAGE_SIZE = 30
const COPY_ICON_PATH =
  'M8 8H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2M10 4h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'
const CHECK_ICON_PATH = 'M20 6L9 17l-5-5'

interface EditDraft {
  id: string
  title: string
  prompt: string
  launchConfig: LaunchConfig
}

interface GroupedTasks {
  todo: TaskItem[]
  doing: TaskItem[]
  done: TaskItem[]
  total: number
}

interface PanelState {
  context: ActiveContext
  projects: ProjectSummary[]
  tasks: TaskItem[]
  boardRevision: number
  archiveSummary: ArchiveSummary
  selectedProjectId: string
  followActiveProject: boolean
  launchDefaults: LaunchDefaults
  uiPrefs: UiPrefs
  agents: InstalledAgent[]
  defaultCatalogAgent: string
  catalogAvailable: boolean
  catalogError: string | null
  catalogLoadedOnce: boolean
  modelsByAgent: Map<string, ModelOption[]>
  modelsErrorByAgent: Map<string, string | null>
  loadingAgents: Set<string>
  configOpen: boolean
  archiveOpen: boolean
  archiveQuery: string
  archiveItems: ArchivedTaskItem[]
  archiveLoading: boolean
  archiveHasMore: boolean
  archiveTotalMatched: number
  archiveExpandedIds: Set<string>
  editingId: string | null
  editDraft: EditDraft | null
  configuringTaskId: string | null
  expandedIds: Set<string>
  launchingIds: Set<string>
  copiedId: string | null
  confirmClearDone: boolean
  draggingId: string | null
}

const state: PanelState = {
  context: {
    workspaceId: null,
    workspacePath: null,
    workspaceName: null,
    branch: null,
    projectId: null,
    projectName: null
  },
  projects: [],
  tasks: [],
  boardRevision: 0,
  archiveSummary: { ...EMPTY_ARCHIVE_SUMMARY, countByProject: {} },
  selectedProjectId: INBOX_PROJECT_ID,
  followActiveProject: true,
  launchDefaults: { ...DEFAULT_LAUNCH_DEFAULTS },
  uiPrefs: {
    filter: DEFAULT_UI_PREFS.filter,
    collapsed: { ...DEFAULT_UI_PREFS.collapsed },
    composerLaunch: null,
    composerHeight: null
  },
  agents: [],
  defaultCatalogAgent: '',
  catalogAvailable: true,
  catalogError: null,
  catalogLoadedOnce: false,
  modelsByAgent: new Map(),
  modelsErrorByAgent: new Map(),
  loadingAgents: new Set(),
  configOpen: false,
  archiveOpen: false,
  archiveQuery: '',
  archiveItems: [],
  archiveLoading: false,
  archiveHasMore: false,
  archiveTotalMatched: 0,
  archiveExpandedIds: new Set(),
  editingId: null,
  editDraft: null,
  configuringTaskId: null,
  expandedIds: new Set(),
  launchingIds: new Set(),
  copiedId: null,
  confirmClearDone: false,
  draggingId: null
}

const elProjectSelect = document.getElementById('project-select') as HTMLSelectElement
const elFilterSelect = document.getElementById('filter-select') as HTMLSelectElement
const elArchiveToggle = document.getElementById('archive-toggle') as HTMLButtonElement
const elArchiveBadge = document.getElementById('archive-badge') as HTMLSpanElement
const elArchivePanel = document.getElementById('archive-panel') as HTMLElement
const elArchivePanelMeta = document.getElementById('archive-panel-meta') as HTMLSpanElement
const elArchiveCloseBtn = document.getElementById('archive-close-btn') as HTMLButtonElement
const elArchiveSearchInput = document.getElementById('archive-search-input') as HTMLInputElement
const elArchiveList = document.getElementById('archive-list') as HTMLElement
const elArchiveFoot = document.getElementById('archive-foot') as HTMLElement
const elArchiveLoadMore = document.getElementById('archive-load-more') as HTMLButtonElement
const elLaunchConfigToggle = document.getElementById('launch-config-toggle') as HTMLButtonElement
const elLaunchConfigSummary = document.getElementById('launch-config-summary') as HTMLSpanElement
const elLaunchConfigPanel = document.getElementById('launch-config-panel') as HTMLElement
const elLaunchConfigStatus = document.getElementById('launch-config-status') as HTMLElement
const elRefreshCatalogBtn = document.getElementById('refresh-catalog-btn') as HTMLButtonElement
const elAgentSelect = document.getElementById('agent-select') as HTMLSelectElement
const elModelSelect = document.getElementById('model-select') as HTMLSelectElement
const elEffortSelect = document.getElementById('effort-select') as HTMLSelectElement
const elComposer = document.getElementById('composer') as HTMLFormElement
const elComposerTitle = document.getElementById('composer-title') as HTMLInputElement
const elComposerPrompt = document.getElementById('composer-prompt') as HTMLTextAreaElement
const elComposerResizeHandle = document.getElementById('composer-resize-handle') as HTMLElement
const elComposerAgentSelect = document.getElementById('composer-agent-select') as HTMLSelectElement
const elComposerModelSelect = document.getElementById('composer-model-select') as HTMLSelectElement
const elComposerEffortSelect = document.getElementById('composer-effort-select') as HTMLSelectElement
const elComposerLaunchReset = document.getElementById('composer-launch-reset') as HTMLButtonElement
const elComposerHint = document.getElementById('composer-hint') as HTMLSpanElement
const elComposerSubmit = document.getElementById('composer-submit') as HTMLButtonElement
const elBoard = document.getElementById('board') as HTMLElement
const elConfirmDialog = document.getElementById('confirm-dialog') as HTMLElement
const elConfirmTitle = document.getElementById('confirm-dialog-title') as HTMLElement
const elConfirmDesc = document.getElementById('confirm-dialog-desc') as HTMLElement
const elConfirmReason = document.getElementById('confirm-dialog-reason') as HTMLElement
const elConfirmCancelBtn = document.getElementById('confirm-cancel-btn') as HTMLButtonElement
const elConfirmOkBtn = document.getElementById('confirm-ok-btn') as HTMLButtonElement
const elToast = document.getElementById('toast') as HTMLElement

let toastTimer: number | null = null
let copyTimer: number | null = null
let clearDoneTimer: number | null = null
let heightSaveTimer: number | null = null
let archiveSearchTimer: number | null = null
let archiveSearchSeq = 0
let lastAppliedComposerHeight = DEFAULT_COMPOSER_HEIGHT
let activeDropIndicator: { el: HTMLElement; cls: string } | null = null
let pendingConfirmResolve: ((confirmed: boolean) => void) | null = null

const pendingHiddenRender = {
  all: false,
  board: false,
  launch: false,
  filter: false,
  composerLaunch: false,
  archive: false
}

function showToast(message: string, isError = false): void {
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  elToast.textContent = message
  elToast.classList.toggle('error', isError)
  elToast.classList.remove('hidden')
  toastTimer = window.setTimeout(() => {
    elToast.classList.add('hidden')
    toastTimer = null
  }, isError ? 4200 : 2200)
}

function closeConfirmDialog(confirmed: boolean): void {
  const resolver = pendingConfirmResolve
  pendingConfirmResolve = null
  elConfirmDialog.classList.add('hidden')
  resolver?.(confirmed)
}

function askTerminalFallbackConfirm(agentLabel: string, reason: string): Promise<boolean> {
  if (pendingConfirmResolve) {
    closeConfirmDialog(false)
  }
  elConfirmTitle.textContent = `无法以 Chat 启动 ${agentLabel}`
  elConfirmDesc.textContent =
    '当前环境无法以 Chat 打开此任务。确认后将在当前工作区的新终端（Terminal）中启动并发送提示词。'
  const trimmedReason = reason.trim()
  if (trimmedReason) {
    elConfirmReason.textContent = trimmedReason
    elConfirmReason.classList.remove('hidden')
  } else {
    elConfirmReason.textContent = ''
    elConfirmReason.classList.add('hidden')
  }
  elConfirmDialog.classList.remove('hidden')
  queueMicrotask(() => {
    elConfirmOkBtn.focus()
  })
  return new Promise<boolean>((resolve) => {
    pendingConfirmResolve = resolve
  })
}

function activeProjectIdOrInbox(): string {
  return state.context.projectId || INBOX_PROJECT_ID
}

function projectNameById(projectId: string): string {
  if (projectId === ALL_PROJECTS_ID) return '全部项目'
  if (projectId === INBOX_PROJECT_ID) return '未归类'
  if (state.context.projectId === projectId && state.context.projectName) {
    return state.context.projectName
  }
  const found = state.projects.find((p) => p.id === projectId)
  if (found) return found.name
  const tail = projectId.split(/[/:\\]/).filter(Boolean).pop()
  return tail || projectId
}

function targetCreateProjectId(): string {
  if (state.selectedProjectId === ALL_PROJECTS_ID) {
    return activeProjectIdOrInbox()
  }
  return state.selectedProjectId
}

function visibleTasks(): TaskItem[] {
  if (state.selectedProjectId === ALL_PROJECTS_ID) {
    return state.tasks
  }
  return state.tasks.filter((t) => t.projectId === state.selectedProjectId)
}

function compareTasksInStatus(status: TaskStatus, a: TaskItem, b: TaskItem): number {
  if (status === 'todo' && a.pinned !== b.pinned) return a.pinned ? -1 : 1
  return a.order - b.order || b.updatedAt - a.updatedAt
}

function groupVisibleTasks(): GroupedTasks {
  const todo: TaskItem[] = []
  const doing: TaskItem[] = []
  const done: TaskItem[] = []
  const allProjects = state.selectedProjectId === ALL_PROJECTS_ID
  for (const task of state.tasks) {
    if (!allProjects && task.projectId !== state.selectedProjectId) continue
    if (task.status === 'todo') todo.push(task)
    else if (task.status === 'doing') doing.push(task)
    else done.push(task)
  }
  todo.sort((a, b) => compareTasksInStatus('todo', a, b))
  doing.sort((a, b) => compareTasksInStatus('doing', a, b))
  done.sort((a, b) => compareTasksInStatus('done', a, b))
  return {
    todo,
    doing,
    done,
    total: todo.length + doing.length + done.length
  }
}

function tasksByStatus(status: TaskStatus): TaskItem[] {
  return groupVisibleTasks()[status]
}

function archivedCountForSelectedProject(): number {
  if (state.selectedProjectId === ALL_PROJECTS_ID) {
    return state.archiveSummary.totalCount
  }
  return state.archiveSummary.countByProject[state.selectedProjectId] ?? 0
}

function formatShortDate(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function taskPromptForCopy(task: TaskItem): string {
  return task.prompt.trim() || task.title.trim()
}

function clampComposerHeight(height: number): number {
  const viewportMax = Math.max(MIN_COMPOSER_HEIGHT, Math.floor(window.innerHeight * 0.48))
  const upper = Math.min(MAX_COMPOSER_HEIGHT, viewportMax)
  return Math.round(Math.max(MIN_COMPOSER_HEIGHT, Math.min(upper, height)))
}

function applyComposerHeight(height: number | null | undefined): void {
  const target = clampComposerHeight(height ?? DEFAULT_COMPOSER_HEIGHT)
  lastAppliedComposerHeight = target
  elComposerPrompt.style.height = `${target}px`
}

function schedulePersistComposerHeight(height: number): void {
  const clamped = clampComposerHeight(height)
  if (clamped === state.uiPrefs.composerHeight) return
  if (heightSaveTimer !== null) window.clearTimeout(heightSaveTimer)
  heightSaveTimer = window.setTimeout(() => {
    heightSaveTimer = null
    void saveUiPrefs({ composerHeight: clamped })
  }, 180)
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below for sandboxed frames where Clipboard API is restricted.
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  ta.style.pointerEvents = 'none'
  document.body.appendChild(ta)
  ta.focus()
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  document.body.removeChild(ta)
  return ok
}

function createSvg(pathD: string, extra?: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('class', extra ? `ico ${extra}` : 'ico')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', pathD)
  svg.appendChild(path)
  return svg
}

function launchConfigsEqual(a: LaunchConfig, b: LaunchConfig): boolean {
  return a.agent === b.agent && a.model === b.model && a.effort === b.effort
}

function getComposerLaunch(): LaunchConfig {
  return state.uiPrefs.composerLaunch ?? state.launchDefaults
}

function isComposerLaunchModified(): boolean {
  if (!state.uiPrefs.composerLaunch) return false
  return !launchConfigsEqual(state.uiPrefs.composerLaunch, state.launchDefaults)
}

function defaultAgentId(): string {
  return (
    state.agents.find((a) => a.isDefault)?.id ??
    state.defaultCatalogAgent ??
    state.agents[0]?.id ??
    ''
  )
}

function effectiveAgentForCatalog(agent: string): string {
  return agent.trim() || defaultAgentId()
}

function modelsForAgent(agent: string): ModelOption[] {
  const key = effectiveAgentForCatalog(agent)
  if (!key) return []
  return state.modelsByAgent.get(key) ?? []
}

function isLoadingAgent(agent: string): boolean {
  const key = effectiveAgentForCatalog(agent)
  return state.loadingAgents.has(key) || state.loadingAgents.has('')
}

function shortAgentName(agentId: string): string {
  const found = state.agents.find((a) => a.id === agentId)
  if (found) return found.name
  return agentId
}

function resolveModelOption(agent: string, modelId: string): ModelOption | null {
  const models = modelsForAgent(agent)
  if (modelId) {
    const exact = models.find((m) => m.id === modelId)
    if (exact) return exact
  }
  return models.find((m) => m.isDefault) ?? models[0] ?? null
}

function formatLaunchSummary(
  agent: string,
  model: string,
  effort: string
): { text: string; tooltip: string } {
  const resolvedAgent = effectiveAgentForCatalog(agent)
  const agentLabel = resolvedAgent ? shortAgentName(resolvedAgent) : '自动 Agent'
  const models = modelsForAgent(resolvedAgent)
  const exactModel = model ? models.find((m) => m.id === model) ?? null : null
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null
  const activeModel = exactModel ?? (model ? null : defaultModel)

  const modelLabel = exactModel?.label || model || defaultModel?.label || '默认模型'
  const effectiveEffort = effort || activeModel?.defaultEffort || ''
  const effortObj = effectiveEffort
    ? activeModel?.efforts.find((e) => e.value === effectiveEffort) ?? null
    : null
  const effortLabel = effortObj?.label || effectiveEffort

  const parts = [agentLabel, modelLabel]
  if (effortLabel) parts.push(effortLabel)

  const lines = [
    `Agent: ${agentLabel}${agent ? '' : '（默认）'}`,
    `模型: ${modelLabel}${model ? '' : '（默认）'}`,
    `思考强度: ${effortLabel || '默认'}${effort ? '' : '（默认）'}`
  ]
  return {
    text: parts.join(' · '),
    tooltip: lines.join('\n')
  }
}

function populateLaunchSelects(
  els: {
    agentSelect: HTMLSelectElement
    modelSelect: HTMLSelectElement
    effortSelect: HTMLSelectElement
  },
  config: LaunchConfig,
  compactLabels = false
): void {
  const loading = isLoadingAgent(config.agent)

  // Agent select
  els.agentSelect.replaceChildren()
  if (state.agents.length === 0) {
    const opt = document.createElement('option')
    opt.value = config.agent || ''
    opt.textContent = config.agent || (loading ? '加载中…' : compactLabels ? '自动 Agent' : '自动（Orca 默认）')
    els.agentSelect.appendChild(opt)
    els.agentSelect.disabled = loading
  } else {
    els.agentSelect.disabled = false
    const autoOpt = document.createElement('option')
    const defAgent = state.agents.find((a) => a.isDefault)
    autoOpt.value = ''
    autoOpt.textContent = defAgent
      ? compactLabels
        ? `${defAgent.name} (默认)`
        : `自动 (${defAgent.name})`
      : '自动'
    els.agentSelect.appendChild(autoOpt)

    for (const agent of state.agents) {
      const opt = document.createElement('option')
      opt.value = agent.id
      opt.textContent = agent.isDefault && !compactLabels ? `${agent.name} · 默认` : agent.name
      els.agentSelect.appendChild(opt)
    }
    if (config.agent && !state.agents.some((a) => a.id === config.agent)) {
      const customOpt = document.createElement('option')
      customOpt.value = config.agent
      customOpt.textContent = config.agent
      els.agentSelect.appendChild(customOpt)
    }
    els.agentSelect.value = config.agent
  }

  // Model select
  els.modelSelect.replaceChildren()
  const models = modelsForAgent(config.agent)
  const defaultModel = models.find((m) => m.isDefault)
  const modelAutoOpt = document.createElement('option')
  modelAutoOpt.value = ''
  if (defaultModel) {
    modelAutoOpt.textContent = compactLabels
      ? `${defaultModel.label} (默认)`
      : `跟随默认 (${defaultModel.label})`
  } else {
    modelAutoOpt.textContent = loading ? '模型加载中…' : compactLabels ? '默认模型' : '跟随 Agent 默认'
  }
  els.modelSelect.appendChild(modelAutoOpt)

  for (const model of models) {
    const opt = document.createElement('option')
    opt.value = model.id
    opt.textContent = model.label
    els.modelSelect.appendChild(opt)
  }
  if (config.model && !models.some((m) => m.id === config.model)) {
    const customOpt = document.createElement('option')
    customOpt.value = config.model
    customOpt.textContent = config.model
    els.modelSelect.appendChild(customOpt)
  }
  els.modelSelect.value = config.model
  els.modelSelect.disabled = loading && models.length === 0
  const selectedModelOpt = els.modelSelect.selectedOptions[0]
  els.modelSelect.title = selectedModelOpt?.textContent || '模型'

  // Effort select
  els.effortSelect.replaceChildren()
  const activeModel = resolveModelOption(config.agent, config.model)
  const efforts = activeModel?.efforts ?? []
  const effortAutoOpt = document.createElement('option')
  effortAutoOpt.value = ''
  if (activeModel?.defaultEffort) {
    const defEffLabel =
      efforts.find((e) => e.value === activeModel.defaultEffort)?.label || activeModel.defaultEffort
    effortAutoOpt.textContent = compactLabels
      ? `${defEffLabel} (默认)`
      : `跟随模型默认 (${defEffLabel})`
  } else {
    effortAutoOpt.textContent = compactLabels ? '默认思考' : '跟随模型默认'
  }
  els.effortSelect.appendChild(effortAutoOpt)

  for (const eff of efforts) {
    const opt = document.createElement('option')
    opt.value = eff.value
    opt.textContent = eff.label
    els.effortSelect.appendChild(opt)
  }
  if (config.effort && !efforts.some((e) => e.value === config.effort)) {
    const customOpt = document.createElement('option')
    customOpt.value = config.effort
    customOpt.textContent = config.effort
    els.effortSelect.appendChild(customOpt)
  }
  els.effortSelect.value = config.effort
  els.effortSelect.disabled = efforts.length === 0 && !config.effort
}

function nextConfigAfterModelChange(
  prev: LaunchConfig,
  nextModel: string
): LaunchConfig {
  const models = modelsForAgent(prev.agent)
  const candidateModel = nextModel
    ? models.find((m) => m.id === nextModel)
    : models.find((m) => m.isDefault) ?? models[0]
  const validEffort =
    !prev.effort ||
    !candidateModel ||
    candidateModel.efforts.some((e) => e.value === prev.effort)
  return {
    agent: prev.agent,
    model: nextModel,
    effort: validEffort ? prev.effort : ''
  }
}

function renderProjectSelect(): void {
  const options: { id: string; label: string }[] = []
  const seen = new Set<string>()
  const activeId = state.context.projectId

  if (activeId) {
    options.push({ id: activeId, label: `${projectNameById(activeId)} (当前)` })
    seen.add(activeId)
  }

  for (const p of state.projects) {
    if (seen.has(p.id)) continue
    options.push({ id: p.id, label: p.name })
    seen.add(p.id)
  }

  for (const t of state.tasks) {
    if (seen.has(t.projectId) || t.projectId === INBOX_PROJECT_ID) continue
    options.push({ id: t.projectId, label: projectNameById(t.projectId) })
    seen.add(t.projectId)
  }

  const hasInboxTasks = state.tasks.some((t) => t.projectId === INBOX_PROJECT_ID)
  if (!activeId || hasInboxTasks || state.selectedProjectId === INBOX_PROJECT_ID) {
    options.push({ id: INBOX_PROJECT_ID, label: '未归类' })
    seen.add(INBOX_PROJECT_ID)
  }

  options.push({ id: ALL_PROJECTS_ID, label: '全部项目' })

  if (state.followActiveProject) {
    state.selectedProjectId = activeProjectIdOrInbox()
  } else if (!seen.has(state.selectedProjectId) && state.selectedProjectId !== ALL_PROJECTS_ID) {
    state.selectedProjectId = activeProjectIdOrInbox()
    state.followActiveProject = true
  }

  elProjectSelect.replaceChildren()
  for (const opt of options) {
    const o = document.createElement('option')
    o.value = opt.id
    o.textContent = opt.label
    elProjectSelect.appendChild(o)
  }
  elProjectSelect.value = state.selectedProjectId

  const targetName = projectNameById(targetCreateProjectId())
  elComposerHint.textContent =
    state.selectedProjectId === ALL_PROJECTS_ID
      ? `新待办将归入「${targetName}」`
      : `归属项目：${targetName}`
}

function renderFilterSelect(grouped?: GroupedTasks): void {
  const g = grouped ?? groupVisibleTasks()
  const labels: Record<StatusFilter, string> = {
    all: `全部 (${g.total})`,
    todo: `待办 (${g.todo.length})`,
    doing: `进行中 (${g.doing.length})`,
    done: `已完成 (${g.done.length})`
  }

  for (const opt of Array.from(elFilterSelect.options)) {
    const val = opt.value as StatusFilter
    if (labels[val]) opt.textContent = labels[val]
  }
  elFilterSelect.value = state.uiPrefs.filter
}

function renderArchiveToggle(): void {
  const count = archivedCountForSelectedProject()
  elArchiveToggle.classList.toggle('active', state.archiveOpen)
  elArchiveToggle.setAttribute('aria-expanded', String(state.archiveOpen))
  if (count > 0) {
    elArchiveBadge.textContent = count > 999 ? '999+' : String(count)
    elArchiveBadge.classList.remove('hidden')
    elArchiveToggle.title = `搜索已归档任务（当前范围 ${count} 条）`
  } else {
    elArchiveBadge.classList.add('hidden')
    elArchiveToggle.title = '搜索已归档任务'
  }
}

function renderArchivePanel(): void {
  elArchivePanel.classList.toggle('hidden', !state.archiveOpen)
  renderArchiveToggle()
  if (!state.archiveOpen) {
    if (elArchiveList.childNodes.length > 0) {
      elArchiveList.replaceChildren()
    }
    elArchiveFoot.classList.add('hidden')
    return
  }

  const totalInScope = archivedCountForSelectedProject()
  const scopeLabel =
    state.selectedProjectId === ALL_PROJECTS_ID ? '全部项目' : projectNameById(state.selectedProjectId)
  if (state.archiveLoading && state.archiveItems.length === 0) {
    elArchivePanelMeta.textContent = '搜索中…'
  } else if (state.archiveQuery.trim()) {
    elArchivePanelMeta.textContent = state.archiveHasMore
      ? `${scopeLabel} · 匹配 ${state.archiveItems.length}+ 条`
      : `${scopeLabel} · 匹配 ${state.archiveItems.length} 条`
  } else {
    elArchivePanelMeta.textContent = `${scopeLabel} · 共 ${totalInScope} 条`
  }

  elArchiveList.replaceChildren()
  if (state.archiveLoading && state.archiveItems.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty-hint'
    empty.textContent = '正在加载已归档任务…'
    elArchiveList.appendChild(empty)
    elArchiveFoot.classList.add('hidden')
    return
  }

  if (state.archiveItems.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty-hint'
    empty.textContent = state.archiveQuery.trim()
      ? '没有匹配的归档任务'
      : '当前范围暂无已归档任务（已完成超 7 天或每项目超 20 条会自动归档）'
    elArchiveList.appendChild(empty)
    elArchiveFoot.classList.add('hidden')
    return
  }

  for (const item of state.archiveItems) {
    const row = document.createElement('article')
    row.className = state.archiveExpandedIds.has(item.id)
      ? 'archive-item expanded'
      : 'archive-item'

    const body = document.createElement('div')
    body.className = 'archive-item-body'
    body.addEventListener('click', () => {
      if (state.archiveExpandedIds.has(item.id)) state.archiveExpandedIds.delete(item.id)
      else state.archiveExpandedIds.add(item.id)
      row.classList.toggle('expanded')
    })

    const titleEl = document.createElement('div')
    titleEl.className = 'archive-item-title'
    titleEl.textContent = displayTitle(item)
    body.appendChild(titleEl)

    const promptText = item.prompt.trim()
    if (promptText && promptText !== titleEl.textContent) {
      const promptEl = document.createElement('div')
      promptEl.className = 'archive-item-prompt'
      promptEl.textContent = promptText
      body.appendChild(promptEl)
    }

    row.appendChild(body)

    const foot = document.createElement('div')
    foot.className = 'archive-item-foot'

    const meta = document.createElement('div')
    meta.className = 'card-meta'
    const doneDate = formatShortDate(item.completedAt ?? item.archivedAt)
    if (doneDate) {
      const datePill = document.createElement('span')
      datePill.className = 'meta-pill'
      datePill.textContent = doneDate
      meta.appendChild(datePill)
    }
    if (state.selectedProjectId === ALL_PROJECTS_ID) {
      const projPill = document.createElement('span')
      projPill.className = 'meta-pill'
      projPill.textContent = projectNameById(item.projectId)
      meta.appendChild(projPill)
    }
    if (item.lastLaunch?.agent) {
      const agentPill = document.createElement('span')
      agentPill.className = 'meta-pill accent'
      agentPill.textContent = shortAgentName(item.lastLaunch.agent)
      meta.appendChild(agentPill)
    }
    foot.appendChild(meta)

    const actions = document.createElement('div')
    actions.className = 'archive-item-actions'

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'ghost-xs-btn'
    copyBtn.textContent = '复制'
    copyBtn.title = '复制提示词到剪贴板'
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void copyText(taskPromptForCopy(item)).then((ok) => {
        showToast(ok ? '已复制归档提示词' : '复制失败', !ok)
      })
    })

    const restoreBtn = document.createElement('button')
    restoreBtn.type = 'button'
    restoreBtn.className = 'ghost-xs-btn'
    restoreBtn.textContent = '恢复待办'
    restoreBtn.title = '从归档恢复到待办列表'
    restoreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void handleRestoreArchived(item)
    })

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'ghost-xs-btn'
    delBtn.textContent = '删除'
    delBtn.title = '永久删除该归档任务'
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void handleDeleteArchived(item)
    })

    actions.append(copyBtn, restoreBtn, delBtn)
    foot.appendChild(actions)
    row.appendChild(foot)
    elArchiveList.appendChild(row)
  }

  elArchiveFoot.classList.toggle('hidden', !state.archiveHasMore)
  elArchiveLoadMore.disabled = state.archiveLoading
  elArchiveLoadMore.textContent = state.archiveLoading ? '加载中…' : '加载更多'
}

function openArchivePanel(focusSearch = false): void {
  state.archiveOpen = true
  if (state.configOpen) {
    state.configOpen = false
    renderLaunchConfig()
  }
  renderArchivePanel()
  void searchArchive(true)
  if (focusSearch) {
    queueMicrotask(() => {
      elArchiveSearchInput.focus()
      elArchiveSearchInput.select()
    })
  }
}

async function searchArchive(reset: boolean): Promise<void> {
  const seq = ++archiveSearchSeq
  const offset = reset ? 0 : state.archiveItems.length
  state.archiveLoading = true
  renderArchivePanel()
  try {
    const payload: { query?: string; projectId?: string; limit?: number; offset?: number } = {
      projectId: state.selectedProjectId,
      limit: ARCHIVE_PAGE_SIZE,
      offset
    }
    const q = state.archiveQuery.trim()
    if (q) payload.query = q
    const res = await orca.plugin.request('archive.search', payload)
    if (seq !== archiveSearchSeq) return
    state.archiveItems = reset ? res.items : [...state.archiveItems, ...res.items]
    state.archiveHasMore = res.hasMore
    state.archiveTotalMatched = res.totalMatched
  } catch (err) {
    if (seq !== archiveSearchSeq) return
    showToast(err instanceof Error ? err.message : '搜索归档失败', true)
  } finally {
    if (seq === archiveSearchSeq) {
      state.archiveLoading = false
      renderArchivePanel()
    }
  }
}

async function handleRestoreArchived(item: ArchivedTaskItem): Promise<void> {
  try {
    const res = await orca.plugin.request('archive.restore', {
      id: item.id,
      targetStatus: 'todo'
    })
    state.tasks = res.tasks
    state.boardRevision = res.revision
    state.archiveSummary = res.archiveSummary
    state.archiveItems = state.archiveItems.filter((a) => a.id !== item.id)
    renderAll()
    renderArchivePanel()
    showToast('已恢复到待办')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '恢复失败', true)
  }
}

async function handleDeleteArchived(item: ArchivedTaskItem): Promise<void> {
  try {
    const res = await orca.plugin.request('archive.delete', { id: item.id })
    state.boardRevision = res.revision
    state.archiveSummary = res.archiveSummary
    state.archiveItems = state.archiveItems.filter((a) => a.id !== item.id)
    renderArchivePanel()
    if (!state.uiPrefs.collapsed.done || state.uiPrefs.filter === 'done') {
      renderBoard()
    }
    showToast('已删除归档记录')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除归档失败', true)
  }
}

function renderLaunchConfig(): void {
  elLaunchConfigPanel.classList.toggle('hidden', !state.configOpen)
  elLaunchConfigToggle.classList.toggle('active', state.configOpen)
  elLaunchConfigToggle.setAttribute('aria-expanded', String(state.configOpen))

  const activeAgent = effectiveAgentForCatalog(state.launchDefaults.agent)
  const parts: string[] = []
  if (activeAgent) parts.push(shortAgentName(activeAgent))
  if (state.launchDefaults.effort) parts.push(state.launchDefaults.effort)
  elLaunchConfigSummary.textContent = parts.length > 0 ? parts.join(' · ') : '启动设置'

  const loadingDefault = isLoadingAgent(state.launchDefaults.agent)
  const modelsError = activeAgent ? state.modelsErrorByAgent.get(activeAgent) : null

  if (loadingDefault) {
    elLaunchConfigStatus.textContent = '正在读取本机 Orca Agent 与模型列表…'
    elLaunchConfigStatus.classList.remove('hidden')
  } else if (state.catalogLoadedOnce && !state.catalogAvailable) {
    elLaunchConfigStatus.textContent =
      state.catalogError || '未能读取本地 Agent 列表，可直接使用任务卡片上的「复制」按钮。'
    elLaunchConfigStatus.classList.remove('hidden')
  } else if (modelsError) {
    elLaunchConfigStatus.textContent = `模型列表读取失败：${modelsError}`
    elLaunchConfigStatus.classList.remove('hidden')
  } else {
    elLaunchConfigStatus.classList.add('hidden')
  }

  populateLaunchSelects(
    {
      agentSelect: elAgentSelect,
      modelSelect: elModelSelect,
      effortSelect: elEffortSelect
    },
    state.launchDefaults,
    false
  )
}

function renderComposerLaunchBar(): void {
  const current = getComposerLaunch()
  populateLaunchSelects(
    {
      agentSelect: elComposerAgentSelect,
      modelSelect: elComposerModelSelect,
      effortSelect: elComposerEffortSelect
    },
    current,
    true
  )
  const modified = isComposerLaunchModified()
  elComposerLaunchReset.classList.toggle('modified', modified)
  elComposerLaunchReset.disabled = !modified
  elComposerLaunchReset.title = modified
    ? '恢复为右上角默认启动配置'
    : '当前已与右上角默认启动配置一致'
}

function refreshActiveEditFormSelects(): void {
  if (!state.editingId || !state.editDraft) return
  const agentSel = elBoard.querySelector<HTMLSelectElement>('[data-edit-launch="agent"]')
  const modelSel = elBoard.querySelector<HTMLSelectElement>('[data-edit-launch="model"]')
  const effortSel = elBoard.querySelector<HTMLSelectElement>('[data-edit-launch="effort"]')
  if (!agentSel || !modelSel || !effortSel) return
  populateLaunchSelects(
    { agentSelect: agentSel, modelSelect: modelSel, effortSelect: effortSel },
    state.editDraft.launchConfig,
    false
  )
}

function buildEditForm(task: TaskItem): HTMLElement {
  if (!state.editDraft || state.editDraft.id !== task.id) {
    state.editDraft = {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      launchConfig: resolveEffectiveLaunchConfig(task.launchConfig, state.launchDefaults)
    }
  }
  const draft = state.editDraft

  const form = document.createElement('form')
  form.className = 'edit-form'

  const titleInput = document.createElement('input')
  titleInput.className = 'edit-input'
  titleInput.type = 'text'
  titleInput.maxLength = 160
  titleInput.placeholder = '标题（选填）'
  titleInput.value = draft.title
  titleInput.addEventListener('input', () => {
    draft.title = titleInput.value
  })

  const promptArea = document.createElement('textarea')
  promptArea.className = 'edit-textarea'
  promptArea.placeholder = '任务提示词'
  promptArea.value = draft.prompt
  promptArea.addEventListener('input', () => {
    draft.prompt = promptArea.value
  })

  const launchSection = document.createElement('div')
  launchSection.className = 'edit-launch-section'

  const launchHead = document.createElement('div')
  launchHead.className = 'card-launch-editor-head'

  const launchTitle = document.createElement('span')
  launchTitle.className = 'card-launch-editor-title'
  launchTitle.textContent = '启动配置（仅当前任务）'

  const resetDefaultBtn = document.createElement('button')
  resetDefaultBtn.type = 'button'
  resetDefaultBtn.className = 'ghost-xs-btn'
  resetDefaultBtn.textContent = '恢复默认'
  resetDefaultBtn.title = '恢复为右上角默认启动配置'

  launchHead.append(launchTitle, resetDefaultBtn)

  const grid = document.createElement('div')
  grid.className = 'card-launch-grid'

  const createField = (labelText: string, dataKey: string): HTMLSelectElement => {
    const row = document.createElement('label')
    row.className = 'field-row'
    const lbl = document.createElement('span')
    lbl.className = 'field-label'
    lbl.textContent = labelText
    const sel = document.createElement('select')
    sel.className = 'select compact-select'
    sel.dataset.editLaunch = dataKey
    sel.setAttribute('aria-label', labelText)
    row.append(lbl, sel)
    grid.appendChild(row)
    return sel
  }

  const editAgentSelect = createField('Agent', 'agent')
  const editModelSelect = createField('模型', 'model')
  const editEffortSelect = createField('思考', 'effort')

  const syncSelects = () => {
    populateLaunchSelects(
      {
        agentSelect: editAgentSelect,
        modelSelect: editModelSelect,
        effortSelect: editEffortSelect
      },
      draft.launchConfig,
      false
    )
  }
  syncSelects()

  if (!state.modelsByAgent.has(effectiveAgentForCatalog(draft.launchConfig.agent))) {
    void ensureAgentCatalog(draft.launchConfig.agent, false)
  }

  editAgentSelect.addEventListener('change', () => {
    draft.launchConfig = {
      agent: editAgentSelect.value,
      model: '',
      effort: ''
    }
    syncSelects()
    void ensureAgentCatalog(draft.launchConfig.agent, false)
  })

  editModelSelect.addEventListener('change', () => {
    draft.launchConfig = nextConfigAfterModelChange(draft.launchConfig, editModelSelect.value)
    syncSelects()
  })

  editEffortSelect.addEventListener('change', () => {
    draft.launchConfig = {
      ...draft.launchConfig,
      effort: editEffortSelect.value
    }
    syncSelects()
  })

  resetDefaultBtn.addEventListener('click', () => {
    draft.launchConfig = { ...state.launchDefaults }
    syncSelects()
    void ensureAgentCatalog(draft.launchConfig.agent, false)
  })

  launchSection.append(launchHead, grid)

  const actions = document.createElement('div')
  actions.className = 'edit-actions'

  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'action-btn'
  cancelBtn.textContent = '取消'
  cancelBtn.addEventListener('click', () => {
    state.editingId = null
    state.editDraft = null
    renderBoard()
  })

  const saveBtn = document.createElement('button')
  saveBtn.type = 'submit'
  saveBtn.className = 'primary-btn'
  saveBtn.textContent = '保存'

  const submitEdit = async () => {
    const nextTitle = titleInput.value.trim()
    const nextPrompt = promptArea.value
    if (!nextTitle && !nextPrompt.trim()) {
      showToast('标题和提示词不能同时为空', true)
      return
    }
    saveBtn.disabled = true
    try {
      const res = await orca.plugin.request('tasks.update', {
        id: task.id,
        title: nextTitle,
        prompt: nextPrompt,
        launchConfig: { ...draft.launchConfig }
      })
      state.tasks = res.tasks
      state.boardRevision = Math.max(state.boardRevision, res.revision)
      if (res.archiveSummary) state.archiveSummary = res.archiveSummary
      state.editingId = null
      state.editDraft = null
      renderAll()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败', true)
      saveBtn.disabled = false
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void submitEdit()
  })

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      void submitEdit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      state.editingId = null
      state.editDraft = null
      renderBoard()
    }
  }
  titleInput.addEventListener('keydown', onKeyDown)
  promptArea.addEventListener('keydown', onKeyDown)

  actions.append(cancelBtn, saveBtn)
  form.append(titleInput, promptArea, launchSection, actions)

  queueMicrotask(() => {
    promptArea.focus()
    promptArea.setSelectionRange(promptArea.value.length, promptArea.value.length)
  })
  return form
}

function buildInlineLaunchEditor(task: TaskItem): HTMLElement {
  const currentConfig = resolveEffectiveLaunchConfig(task.launchConfig, state.launchDefaults)
  const box = document.createElement('div')
  box.className = 'card-launch-editor'
  box.addEventListener('click', (e) => e.stopPropagation())

  const head = document.createElement('div')
  head.className = 'card-launch-editor-head'

  const title = document.createElement('span')
  title.className = 'card-launch-editor-title'
  title.textContent = '修改此任务的启动配置'

  const headActions = document.createElement('div')
  headActions.className = 'card-launch-editor-actions'

  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.className = 'ghost-xs-btn'
  resetBtn.textContent = '恢复默认'
  resetBtn.title = '恢复为右上角默认启动配置'
  resetBtn.addEventListener('click', () => {
    void updateTaskLaunchConfig(task.id, null)
  })

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'ghost-xs-btn'
  closeBtn.textContent = '收起'
  closeBtn.addEventListener('click', () => {
    state.configuringTaskId = null
    renderBoard()
  })

  headActions.append(resetBtn, closeBtn)
  head.append(title, headActions)

  const grid = document.createElement('div')
  grid.className = 'card-launch-grid'

  const makeRow = (labelText: string): HTMLSelectElement => {
    const row = document.createElement('label')
    row.className = 'field-row'
    const lbl = document.createElement('span')
    lbl.className = 'field-label'
    lbl.textContent = labelText
    const sel = document.createElement('select')
    sel.className = 'select compact-select'
    sel.setAttribute('aria-label', labelText)
    row.append(lbl, sel)
    grid.appendChild(row)
    return sel
  }

  const agentSel = makeRow('Agent')
  const modelSel = makeRow('模型')
  const effortSel = makeRow('思考')

  populateLaunchSelects(
    { agentSelect: agentSel, modelSelect: modelSel, effortSelect: effortSel },
    currentConfig,
    false
  )

  agentSel.addEventListener('change', () => {
    const next: LaunchConfig = {
      agent: agentSel.value,
      model: '',
      effort: ''
    }
    void updateTaskLaunchConfig(task.id, next)
    void ensureAgentCatalog(next.agent, false)
  })

  modelSel.addEventListener('change', () => {
    const next = nextConfigAfterModelChange(currentConfig, modelSel.value)
    void updateTaskLaunchConfig(task.id, next)
  })

  effortSel.addEventListener('change', () => {
    const next: LaunchConfig = {
      ...currentConfig,
      effort: effortSel.value
    }
    void updateTaskLaunchConfig(task.id, next)
  })

  box.append(head, grid)
  return box
}

function buildCard(task: TaskItem, index: number): HTMLElement {
  const card = document.createElement('article')
  card.className = `card status-${task.status}`
  if (task.status === 'todo' && task.pinned) card.classList.add('pinned')
  if (state.expandedIds.has(task.id)) card.classList.add('expanded')
  card.dataset.id = task.id
  card.dataset.status = task.status
  card.dataset.index = String(index)

  if (state.editingId === task.id) {
    card.appendChild(buildEditForm(task))
    return card
  }

  card.draggable = state.configuringTaskId !== task.id
  card.addEventListener('dragstart', (e) => {
    if (state.configuringTaskId === task.id) {
      e.preventDefault()
      return
    }
    state.draggingId = task.id
    card.classList.add('dragging')
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', task.id)
    }
  })
  card.addEventListener('dragend', () => {
    state.draggingId = null
    card.classList.remove('dragging')
    clearDropIndicators()
  })
  card.addEventListener('dragover', (e) => {
    if (!state.draggingId || state.draggingId === task.id) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    const rect = card.getBoundingClientRect()
    const before = e.clientY < rect.top + rect.height / 2
    setDropIndicator(card, before ? 'drop-before' : 'drop-after')
  })
  card.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const draggedId = state.draggingId || e.dataTransfer?.getData('text/plain') || ''
    clearDropIndicators()
    if (!draggedId || draggedId === task.id) return
    const rect = card.getBoundingClientRect()
    const before = e.clientY < rect.top + rect.height / 2
    const targetList = tasksByStatus(task.status).filter((t) => t.id !== draggedId)
    const anchorIdx = targetList.findIndex((t) => t.id === task.id)
    const targetIndex = anchorIdx < 0 ? targetList.length : before ? anchorIdx : anchorIdx + 1
    void reorderTask(draggedId, task.status, targetIndex)
  })

  const mainRow = document.createElement('div')
  mainRow.className = 'card-main'

  if (task.status === 'doing' || task.status === 'done') {
    const checkBtn = document.createElement('button')
    checkBtn.type = 'button'
    checkBtn.className = task.status === 'done' ? 'check-btn checked' : 'check-btn'
    checkBtn.title = task.status === 'done' ? '取消完成，退回进行中' : '勾选标记为已完成'
    checkBtn.setAttribute('aria-label', checkBtn.title)
    checkBtn.appendChild(createSvg('M20 6L9 17l-5-5'))
    checkBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const nextStatus: TaskStatus = task.status === 'done' ? 'doing' : 'done'
      void changeTaskStatus(task.id, nextStatus)
    })
    mainRow.appendChild(checkBtn)
  } else {
    const grip = document.createElement('span')
    grip.className = 'drag-handle'
    grip.title = '拖动排序或切换状态'
    grip.appendChild(createSvg('M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01'))
    mainRow.appendChild(grip)
  }

  const body = document.createElement('div')
  body.className = 'card-body'
  body.addEventListener('click', () => {
    if (state.expandedIds.has(task.id)) state.expandedIds.delete(task.id)
    else state.expandedIds.add(task.id)
    card.classList.toggle('expanded')
  })
  body.addEventListener('dblclick', (e) => {
    e.stopPropagation()
    state.configuringTaskId = null
    state.editingId = task.id
    state.editDraft = null
    renderBoard()
  })

  if (task.title.trim()) {
    const titleEl = document.createElement('div')
    titleEl.className = 'card-title'
    titleEl.textContent = task.title.trim()
    body.appendChild(titleEl)

    if (task.prompt.trim()) {
      const promptEl = document.createElement('div')
      promptEl.className = 'card-prompt'
      promptEl.textContent = task.prompt.trim()
      body.appendChild(promptEl)
    }
  } else {
    const promptOnlyEl = document.createElement('div')
    promptOnlyEl.className = 'card-prompt-only'
    promptOnlyEl.textContent = task.prompt.trim() || '未命名任务'
    body.appendChild(promptOnlyEl)
  }

  const metaPills: HTMLElement[] = []
  if (task.status === 'todo' && task.pinned) {
    const pinPill = document.createElement('span')
    pinPill.className = 'meta-pill pin'
    pinPill.textContent = '置顶'
    metaPills.push(pinPill)
  }
  if (state.selectedProjectId === ALL_PROJECTS_ID) {
    const projPill = document.createElement('span')
    projPill.className = 'meta-pill'
    projPill.textContent = projectNameById(task.projectId)
    metaPills.push(projPill)
  }

  let todoLaunchSummary: { text: string; tooltip: string } | null = null
  if (task.status === 'todo') {
    const eff = resolveEffectiveLaunchConfig(task.launchConfig, state.launchDefaults)
    const isCustom = !launchConfigsEqual(eff, state.launchDefaults)
    const isOpen = state.configuringTaskId === task.id
    const summary = formatLaunchSummary(eff.agent, eff.model, eff.effort)
    todoLaunchSummary = summary

    const launchPill = document.createElement('button')
    launchPill.type = 'button'
    launchPill.className = [
      'meta-pill',
      'launch-pill',
      isCustom ? 'custom' : '',
      isOpen ? 'open' : ''
    ]
      .filter(Boolean)
      .join(' ')
    launchPill.title = `${summary.tooltip}\n点击修改此任务的启动配置`
    launchPill.setAttribute('aria-expanded', String(isOpen))
    launchPill.appendChild(
      createSvg(
        'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4',
        'ico-xs'
      )
    )
    const textSpan = document.createElement('span')
    textSpan.textContent = summary.text
    launchPill.appendChild(textSpan)
    launchPill.addEventListener('click', (e) => {
      e.stopPropagation()
      const nextOpen = state.configuringTaskId !== task.id
      state.configuringTaskId = nextOpen ? task.id : null
      renderBoard()
      if (nextOpen) {
        void ensureAgentCatalog(eff.agent, false)
      }
    })
    metaPills.push(launchPill)
  } else if (task.lastLaunch?.agent) {
    const summary = formatLaunchSummary(
      task.lastLaunch.agent,
      task.lastLaunch.model ?? '',
      task.lastLaunch.effort ?? ''
    )
    const launchPill = document.createElement('span')
    launchPill.className = 'meta-pill accent'
    launchPill.textContent = summary.text
    launchPill.title =
      task.lastLaunch.surface === 'terminal'
        ? `${summary.tooltip}\n启动方式: 终端 (Terminal)`
        : summary.tooltip
    metaPills.push(launchPill)
  } else if (task.launchConfig) {
    const eff = resolveEffectiveLaunchConfig(task.launchConfig, state.launchDefaults)
    const summary = formatLaunchSummary(eff.agent, eff.model, eff.effort)
    const launchPill = document.createElement('span')
    launchPill.className = 'meta-pill'
    launchPill.textContent = summary.text
    launchPill.title = summary.tooltip
    metaPills.push(launchPill)
  }

  if (metaPills.length > 0) {
    const meta = document.createElement('div')
    meta.className = 'card-meta'
    meta.append(...metaPills)
    body.appendChild(meta)
  }

  mainRow.appendChild(body)
  card.appendChild(mainRow)

  if (task.status === 'todo' && state.configuringTaskId === task.id) {
    card.appendChild(buildInlineLaunchEditor(task))
  }

  const actions = document.createElement('div')
  actions.className = 'card-actions'

  const leftActions = document.createElement('div')
  leftActions.className = 'card-actions-left'

  if (task.status === 'todo') {
    const launchBtn = document.createElement('button')
    launchBtn.type = 'button'
    launchBtn.className = 'action-btn launch-btn'
    launchBtn.dataset.role = 'launch-btn'
    const launching = state.launchingIds.has(task.id)
    launchBtn.disabled = launching
    launchBtn.title = `在当前工作区新开 Chat 发送提示词并移入进行中\n${todoLaunchSummary?.tooltip ?? ''}`
    launchBtn.appendChild(createSvg('M6 4l14 8-14 8V4z'))
    const label = document.createElement('span')
    label.textContent = launching ? '启动中…' : '启动'
    launchBtn.appendChild(label)
    launchBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void launchTask(task)
    })
    leftActions.appendChild(launchBtn)
  } else if (task.status === 'doing') {
    const completeBtn = document.createElement('button')
    completeBtn.type = 'button'
    completeBtn.className = 'action-btn complete-btn'
    completeBtn.title = '标记为已完成'
    completeBtn.appendChild(createSvg(CHECK_ICON_PATH))
    const label = document.createElement('span')
    label.textContent = '完成'
    completeBtn.appendChild(label)
    completeBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void changeTaskStatus(task.id, 'done')
    })
    leftActions.appendChild(completeBtn)
  } else if (task.status === 'done') {
    const reopenBtn = document.createElement('button')
    reopenBtn.type = 'button'
    reopenBtn.className = 'action-btn'
    reopenBtn.title = '退回到进行中'
    reopenBtn.appendChild(createSvg('M19 12H5M11 19l-7-7 7-7'))
    const label = document.createElement('span')
    label.textContent = '退回进行中'
    reopenBtn.appendChild(label)
    reopenBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void changeTaskStatus(task.id, 'doing')
    })
    leftActions.appendChild(reopenBtn)
  }

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.dataset.role = 'copy-btn'
  const isCopied = state.copiedId === task.id
  copyBtn.className = isCopied ? 'action-btn copied' : 'action-btn'
  copyBtn.title = '复制提示词到剪贴板'
  copyBtn.appendChild(createSvg(isCopied ? CHECK_ICON_PATH : COPY_ICON_PATH))
  const copyLabel = document.createElement('span')
  copyLabel.textContent = isCopied ? '已复制' : '复制'
  copyBtn.appendChild(copyLabel)
  copyBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    void handleCopyTask(task)
  })
  leftActions.appendChild(copyBtn)

  if (task.status === 'todo') {
    const moveDoingBtn = document.createElement('button')
    moveDoingBtn.type = 'button'
    moveDoingBtn.className = 'icon-btn'
    moveDoingBtn.title = '仅移入进行中（不自动启动）'
    moveDoingBtn.setAttribute('aria-label', moveDoingBtn.title)
    moveDoingBtn.appendChild(createSvg('M5 12h14M13 5l7 7-7 7'))
    moveDoingBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void changeTaskStatus(task.id, 'doing')
    })
    leftActions.appendChild(moveDoingBtn)
  } else if (task.status === 'doing') {
    const backTodoBtn = document.createElement('button')
    backTodoBtn.type = 'button'
    backTodoBtn.className = 'icon-btn'
    backTodoBtn.title = '退回待办'
    backTodoBtn.setAttribute('aria-label', backTodoBtn.title)
    backTodoBtn.appendChild(createSvg('M19 12H5M11 19l-7-7 7-7'))
    backTodoBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void changeTaskStatus(task.id, 'todo')
    })
    leftActions.appendChild(backTodoBtn)
  }

  const rightActions = document.createElement('div')
  rightActions.className = 'card-actions-right'

  if (task.status === 'todo') {
    const pinBtn = document.createElement('button')
    pinBtn.type = 'button'
    pinBtn.className = task.pinned ? 'icon-btn pinned' : 'icon-btn'
    pinBtn.title = task.pinned ? '取消置顶' : '置顶待办'
    pinBtn.setAttribute('aria-label', pinBtn.title)
    pinBtn.appendChild(
      createSvg(
        'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'
      )
    )
    pinBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void toggleTaskPinned(task)
    })
    rightActions.appendChild(pinBtn)
  }

  const editBtn = document.createElement('button')
  editBtn.type = 'button'
  editBtn.className = 'icon-btn'
  editBtn.title = '编辑'
  editBtn.setAttribute('aria-label', '编辑')
  editBtn.appendChild(createSvg('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'))
  editBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    state.configuringTaskId = null
    state.editingId = task.id
    state.editDraft = null
    renderBoard()
  })
  rightActions.appendChild(editBtn)

  const deleteBtn = document.createElement('button')
  deleteBtn.type = 'button'
  deleteBtn.className = 'icon-btn danger'
  deleteBtn.title = '删除'
  deleteBtn.setAttribute('aria-label', '删除')
  deleteBtn.appendChild(createSvg('M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6'))
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    void removeTask(task.id)
  })
  rightActions.appendChild(deleteBtn)

  actions.append(leftActions, rightActions)
  card.appendChild(actions)
  return card
}

function clearDropIndicators(): void {
  if (!activeDropIndicator) return
  activeDropIndicator.el.classList.remove(activeDropIndicator.cls)
  activeDropIndicator = null
}

function setDropIndicator(el: HTMLElement, cls: string): void {
  if (activeDropIndicator && activeDropIndicator.el === el && activeDropIndicator.cls === cls) {
    return
  }
  clearDropIndicators()
  el.classList.add(cls)
  activeDropIndicator = { el, cls }
}

function bindDropTarget(target: HTMLElement, status: TaskStatus): void {
  target.addEventListener('dragover', (e) => {
    if (!state.draggingId) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    setDropIndicator(target, 'drag-over')
  })
  target.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && target.contains(e.relatedTarget as Node)) return
    if (activeDropIndicator?.el === target) {
      clearDropIndicators()
    } else {
      target.classList.remove('drag-over')
    }
  })
  target.addEventListener('drop', (e) => {
    e.preventDefault()
    const draggedId = state.draggingId || e.dataTransfer?.getData('text/plain') || ''
    clearDropIndicators()
    if (!draggedId) return
    const targetList = tasksByStatus(status).filter((t) => t.id !== draggedId)
    const insertIndex = status === 'todo' ? targetList.length : 0
    void reorderTask(draggedId, status, insertIndex)
  })
}

function findCardElement(taskId: string): HTMLElement | null {
  for (const card of Array.from(elBoard.querySelectorAll<HTMLElement>('article.card'))) {
    if (card.dataset.id === taskId) return card
  }
  return null
}

function updateCardCopyButton(taskId: string, copied: boolean): void {
  const card = findCardElement(taskId)
  const btn = card?.querySelector<HTMLButtonElement>('[data-role="copy-btn"]')
  if (!btn) return
  btn.classList.toggle('copied', copied)
  const path = btn.querySelector('svg path')
  if (path) {
    path.setAttribute('d', copied ? CHECK_ICON_PATH : COPY_ICON_PATH)
  }
  const label = btn.querySelector('span')
  if (label) {
    label.textContent = copied ? '已复制' : '复制'
  }
}

function updateCardLaunchingButton(taskId: string, launching: boolean): void {
  const card = findCardElement(taskId)
  const btn = card?.querySelector<HTMLButtonElement>('[data-role="launch-btn"]')
  if (!btn) return
  btn.disabled = launching
  const label = btn.querySelector('span')
  if (label) {
    label.textContent = launching ? '启动中…' : '启动'
  }
}

function updateClearDoneButton(confirming: boolean): void {
  const btn = elBoard.querySelector<HTMLButtonElement>('[data-role="clear-done-btn"]')
  if (!btn) return
  btn.classList.toggle('danger-confirm', confirming)
  btn.textContent = confirming ? '确认清空?' : '清空'
}

function renderBoard(grouped?: GroupedTasks): void {
  clearDropIndicators()
  elBoard.replaceChildren()
  const g = grouped ?? groupVisibleTasks()
  const filter = state.uiPrefs.filter
  const statusesToShow: readonly TaskStatus[] = filter === 'all' ? SECTION_ORDER : [filter]
  const archivedCount = archivedCountForSelectedProject()

  for (const status of statusesToShow) {
    const items = g[status]
    const isSingleView = filter !== 'all'
    const collapsed = isSingleView ? false : Boolean(state.uiPrefs.collapsed[status])

    const section = document.createElement('section')
    section.className = collapsed ? 'section collapsed' : 'section'
    section.dataset.status = status

    const header = document.createElement('div')
    header.className = 'section-header'
    bindDropTarget(header, status)

    const toggleBtn = document.createElement('button')
    toggleBtn.type = 'button'
    toggleBtn.className = 'section-toggle'
    toggleBtn.setAttribute('aria-expanded', String(!collapsed))
    toggleBtn.appendChild(createSvg('M6 9l6 6 6-6', 'chevron'))

    const dot = document.createElement('span')
    dot.className = `status-dot ${status}`
    toggleBtn.appendChild(dot)

    const title = document.createElement('span')
    title.className = 'section-title'
    title.textContent = STATUS_META[status].label
    toggleBtn.appendChild(title)

    const count = document.createElement('span')
    count.className = 'section-count'
    count.textContent = String(items.length)
    toggleBtn.appendChild(count)

    toggleBtn.addEventListener('click', () => {
      if (isSingleView) return
      void toggleSectionCollapse(status)
    })
    header.appendChild(toggleBtn)

    if (status === 'done' && items.length > 0) {
      const clearBtn = document.createElement('button')
      clearBtn.type = 'button'
      clearBtn.dataset.role = 'clear-done-btn'
      clearBtn.className = state.confirmClearDone ? 'ghost-xs-btn danger-confirm' : 'ghost-xs-btn'
      clearBtn.textContent = state.confirmClearDone ? '确认清空?' : '清空'
      clearBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void handleClearDone()
      })
      header.appendChild(clearBtn)
    }

    section.appendChild(header)

    const list = document.createElement('div')
    list.className = 'section-list'
    bindDropTarget(list, status)

    // Skip constructing card DOM inside collapsed sections; built on demand when expanded.
    if (!collapsed) {
      if (items.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'empty-hint'
        empty.textContent = STATUS_META[status].empty
        list.appendChild(empty)
      } else {
        items.forEach((task, idx) => {
          list.appendChild(buildCard(task, idx))
        })
      }

      if (status === 'done' && archivedCount > 0) {
        const archiveHintBtn = document.createElement('button')
        archiveHintBtn.type = 'button'
        archiveHintBtn.className = 'archive-hint-btn'
        archiveHintBtn.textContent = `另有 ${archivedCount} 条更早的已完成任务已自动归档 · 点击搜索`
        archiveHintBtn.addEventListener('click', () => {
          openArchivePanel(true)
        })
        list.appendChild(archiveHintBtn)
      }
    }

    section.appendChild(list)
    elBoard.appendChild(section)
  }
}

function renderAll(): void {
  renderProjectSelect()
  const grouped = groupVisibleTasks()
  renderFilterSelect(grouped)
  renderArchiveToggle()
  renderLaunchConfig()
  renderComposerLaunchBar()
  renderBoard(grouped)
}

function renderCatalogDependentViews(): void {
  renderLaunchConfig()
  renderComposerLaunchBar()
  if (state.editingId) {
    refreshActiveEditFormSelects()
  } else {
    renderBoard()
  }
}

function flushHiddenRendersIfVisible(): void {
  if (document.hidden) return
  if (pendingHiddenRender.all) {
    pendingHiddenRender.all = false
    pendingHiddenRender.board = false
    pendingHiddenRender.launch = false
    pendingHiddenRender.filter = false
    pendingHiddenRender.composerLaunch = false
    pendingHiddenRender.archive = false
    renderAll()
    if (state.archiveOpen) {
      renderArchivePanel()
    }
    return
  }
  let grouped: GroupedTasks | undefined
  if (pendingHiddenRender.filter) {
    pendingHiddenRender.filter = false
    grouped = groupVisibleTasks()
    renderFilterSelect(grouped)
  }
  if (pendingHiddenRender.launch) {
    pendingHiddenRender.launch = false
    renderLaunchConfig()
  }
  if (pendingHiddenRender.composerLaunch) {
    pendingHiddenRender.composerLaunch = false
    renderComposerLaunchBar()
  }
  if (pendingHiddenRender.archive) {
    pendingHiddenRender.archive = false
    renderArchivePanel()
  }
  if (pendingHiddenRender.board) {
    pendingHiddenRender.board = false
    if (!state.editingId) {
      renderBoard(grouped)
    }
  }
}

async function loadBoard(): Promise<void> {
  try {
    const snapshot = await orca.plugin.request('board.get')
    state.context = snapshot.context
    state.projects = snapshot.projects
    state.tasks = snapshot.tasks
    state.boardRevision = snapshot.revision
    state.archiveSummary = snapshot.archiveSummary
    state.launchDefaults = snapshot.launchDefaults
    state.uiPrefs = snapshot.uiPrefs
    applyComposerHeight(state.uiPrefs.composerHeight)
    if (state.followActiveProject) {
      state.selectedProjectId = activeProjectIdOrInbox()
    }
    if (document.hidden) {
      pendingHiddenRender.all = true
    } else {
      renderAll()
      if (state.archiveOpen) {
        void searchArchive(true)
      }
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '加载任务看板失败', true)
  }
}

async function ensureAgentCatalog(agent?: string, refresh = false): Promise<void> {
  const requested = (agent ?? '').trim()
  const resolvedKey = effectiveAgentForCatalog(requested)
  const loadKey = requested || resolvedKey || ''

  if (!refresh && state.catalogLoadedOnce && resolvedKey && state.modelsByAgent.has(resolvedKey)) {
    return
  }
  if (state.loadingAgents.has(loadKey)) {
    return
  }

  state.loadingAgents.add(loadKey)
  renderCatalogDependentViews()
  try {
    // Orca's plugin.request strictly validates JSON: never pass keys whose value is `undefined`.
    const payload: { agent?: string; refresh?: boolean } = {}
    if (requested) payload.agent = requested
    if (refresh) payload.refresh = true
    const catalog = await orca.plugin.request('launch.catalog', payload)
    state.catalogLoadedOnce = true
    state.catalogAvailable = catalog.available
    state.catalogError = catalog.error ?? null
    if (catalog.available) {
      state.agents = catalog.agents
      const def = catalog.agents.find((a) => a.isDefault)?.id ?? catalog.selectedAgent
      if (def) state.defaultCatalogAgent = def
      if (catalog.selectedAgent) {
        state.modelsByAgent.set(catalog.selectedAgent, catalog.models)
        state.modelsErrorByAgent.set(catalog.selectedAgent, catalog.modelsError ?? null)
      }
    }
  } catch (err) {
    state.catalogLoadedOnce = true
    state.catalogAvailable = false
    state.catalogError = err instanceof Error ? err.message : '获取 Agent 列表失败'
  } finally {
    state.loadingAgents.delete(loadKey)
    renderCatalogDependentViews()
  }
}

async function preloadRelevantCatalogs(refresh = false): Promise<void> {
  const agentSet = new Set<string>()
  agentSet.add(state.launchDefaults.agent)
  agentSet.add(getComposerLaunch().agent)
  for (const task of visibleTasks()) {
    if (task.status === 'done' && state.uiPrefs.collapsed.done && state.uiPrefs.filter === 'all') {
      continue
    }
    if (task.launchConfig?.agent) agentSet.add(task.launchConfig.agent)
    if (task.lastLaunch?.agent) agentSet.add(task.lastLaunch.agent)
  }

  // Load default/first agent first to populate state.agents
  const ordered = Array.from(agentSet)
  if (ordered.length > 0) {
    await ensureAgentCatalog(ordered[0], refresh)
  }
  const rest = ordered.slice(1).filter((a) => {
    const key = effectiveAgentForCatalog(a)
    return refresh || (key && !state.modelsByAgent.has(key))
  })
  await Promise.all(rest.map((a) => ensureAgentCatalog(a, refresh)))
}

async function saveLaunchDefaults(next: LaunchDefaults): Promise<void> {
  state.launchDefaults = next
  renderLaunchConfig()
  renderComposerLaunchBar()
  if (!state.editingId) renderBoard()
  try {
    const saved = await orca.plugin.request('launch.saveDefaults', next)
    if (!launchConfigsEqual(saved, state.launchDefaults)) {
      state.launchDefaults = saved
      renderLaunchConfig()
      renderComposerLaunchBar()
      if (!state.editingId) renderBoard()
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '保存启动配置失败', true)
  }
}

function launchConfigNullableEqual(a: LaunchConfig | null | undefined, b: LaunchConfig | null | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return launchConfigsEqual(a, b)
}

function uiPrefsEqual(a: UiPrefs, b: UiPrefs): boolean {
  return (
    a.filter === b.filter &&
    a.collapsed.todo === b.collapsed.todo &&
    a.collapsed.doing === b.collapsed.doing &&
    a.collapsed.done === b.collapsed.done &&
    (a.composerHeight ?? null) === (b.composerHeight ?? null) &&
    launchConfigNullableEqual(a.composerLaunch, b.composerLaunch)
  )
}

async function saveUiPrefs(patch: Partial<UiPrefs>): Promise<void> {
  const prev = state.uiPrefs
  const next: UiPrefs = {
    filter: patch.filter ?? prev.filter,
    collapsed: {
      ...prev.collapsed,
      ...(patch.collapsed ?? {})
    },
    composerLaunch:
      'composerLaunch' in patch ? patch.composerLaunch ?? null : prev.composerLaunch ?? null,
    composerHeight:
      'composerHeight' in patch ? patch.composerHeight ?? null : prev.composerHeight ?? null
  }
  state.uiPrefs = next

  const filterChanged = next.filter !== prev.filter
  const collapsedChanged =
    next.collapsed.todo !== prev.collapsed.todo ||
    next.collapsed.doing !== prev.collapsed.doing ||
    next.collapsed.done !== prev.collapsed.done
  const composerLaunchChanged = !launchConfigNullableEqual(next.composerLaunch, prev.composerLaunch)

  if (filterChanged) {
    renderFilterSelect()
  }
  if (composerLaunchChanged) {
    renderComposerLaunchBar()
  }
  if (filterChanged || collapsedChanged) {
    renderBoard()
  }

  // Never send keys whose value is `undefined` to Orca plugin.request
  const payload: Partial<UiPrefs> = {}
  if (patch.filter !== undefined) payload.filter = patch.filter
  if (patch.collapsed !== undefined) payload.collapsed = patch.collapsed
  if ('composerLaunch' in patch) payload.composerLaunch = patch.composerLaunch ?? null
  if ('composerHeight' in patch) payload.composerHeight = patch.composerHeight ?? null

  try {
    const saved = await orca.plugin.request('ui.savePrefs', payload)
    if (!uiPrefsEqual(saved, state.uiPrefs)) {
      const prevSaved = state.uiPrefs
      state.uiPrefs = saved
      if ((saved.composerHeight ?? null) !== (prevSaved.composerHeight ?? null)) {
        applyComposerHeight(saved.composerHeight)
      }
      if (!launchConfigNullableEqual(saved.composerLaunch, prevSaved.composerLaunch)) {
        renderComposerLaunchBar()
      }
    }
  } catch {
    // Keep optimistic local UI state
  }
}

async function toggleSectionCollapse(status: TaskStatus): Promise<void> {
  const nextCollapsed = !state.uiPrefs.collapsed[status]
  await saveUiPrefs({
    collapsed: {
      ...state.uiPrefs.collapsed,
      [status]: nextCollapsed
    }
  })
}

async function updateTaskLaunchConfig(
  taskId: string,
  launchConfig: LaunchConfig | null
): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.update', {
      id: taskId,
      launchConfig
    })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    if (res.archiveSummary) state.archiveSummary = res.archiveSummary
    renderBoard()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '更新任务启动配置失败', true)
  }
}

async function handleCreateTask(): Promise<void> {
  const title = elComposerTitle.value.trim()
  const prompt = elComposerPrompt.value
  if (!title && !prompt.trim()) return

  elComposerSubmit.disabled = true
  try {
    const currentLaunch = { ...getComposerLaunch() }
    const res = await orca.plugin.request('tasks.create', {
      projectId: targetCreateProjectId(),
      title,
      prompt,
      placement: 'top',
      launchConfig: currentLaunch
    })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    elComposerTitle.value = ''
    elComposerPrompt.value = ''
    elComposerTitle.classList.add('hidden')
    if (state.uiPrefs.collapsed.todo) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, todo: false } })
    }
    renderAll()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '创建任务失败', true)
  } finally {
    updateComposerState()
  }
}

async function toggleTaskPinned(task: TaskItem): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.update', {
      id: task.id,
      pinned: !task.pinned
    })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    if (res.archiveSummary) state.archiveSummary = res.archiveSummary
    renderAll()
    showToast(res.task.pinned ? '已置顶' : '已取消置顶')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '更新置顶状态失败', true)
  }
}

async function changeTaskStatus(id: string, status: TaskStatus): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.update', { id, status })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    if (res.archiveSummary) state.archiveSummary = res.archiveSummary
    if (state.configuringTaskId === id && status !== 'todo') {
      state.configuringTaskId = null
    }
    if (status === 'doing' && state.uiPrefs.collapsed.doing) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, doing: false } })
    } else if (status === 'todo' && state.uiPrefs.collapsed.todo) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, todo: false } })
    }
    renderAll()
    if (state.archiveOpen && res.archivedCount) {
      void searchArchive(true)
    }
    if (status === 'done') {
      showToast(
        res.archivedCount
          ? `已标记为已完成（${res.archivedCount} 条较早任务已自动归档）`
          : '已标记为已完成'
      )
    } else if (status === 'doing') {
      showToast('已移入进行中')
    } else if (status === 'todo') {
      showToast('已退回待办')
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '更新状态失败', true)
  }
}

async function reorderTask(
  id: string,
  targetStatus: TaskStatus,
  targetIndex: number
): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.reorder', { id, targetStatus, targetIndex })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    if (res.archiveSummary) state.archiveSummary = res.archiveSummary
    renderAll()
    if (state.archiveOpen && res.archivedCount) {
      void searchArchive(true)
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '排序失败', true)
  }
}

async function removeTask(id: string): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.delete', { id })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    if (state.editingId === id) {
      state.editingId = null
      state.editDraft = null
    }
    if (state.configuringTaskId === id) {
      state.configuringTaskId = null
    }
    renderAll()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除失败', true)
  }
}

async function handleClearDone(): Promise<void> {
  if (!state.confirmClearDone) {
    state.confirmClearDone = true
    updateClearDoneButton(true)
    if (clearDoneTimer !== null) window.clearTimeout(clearDoneTimer)
    clearDoneTimer = window.setTimeout(() => {
      state.confirmClearDone = false
      clearDoneTimer = null
      updateClearDoneButton(false)
    }, 3000)
    return
  }

  state.confirmClearDone = false
  if (clearDoneTimer !== null) {
    window.clearTimeout(clearDoneTimer)
    clearDoneTimer = null
  }
  try {
    const res = await orca.plugin.request('tasks.clearDone', {
      projectId: state.selectedProjectId
    })
    state.tasks = res.tasks
    state.boardRevision = Math.max(state.boardRevision, res.revision)
    renderAll()
    showToast(`已清空 ${res.removed} 条已完成任务`)
  } catch (err) {
    showToast(err instanceof Error ? err.message : '清空失败', true)
  }
}

async function handleCopyTask(task: TaskItem): Promise<void> {
  const ok = await copyText(taskPromptForCopy(task))
  if (!ok) {
    showToast('复制失败，请点击卡片展开后手动选中复制', true)
    return
  }
  const prevCopied = state.copiedId
  if (prevCopied && prevCopied !== task.id) {
    updateCardCopyButton(prevCopied, false)
  }
  state.copiedId = task.id
  updateCardCopyButton(task.id, true)
  showToast('已复制提示词')
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    if (state.copiedId === task.id) {
      state.copiedId = null
      updateCardCopyButton(task.id, false)
    }
    copyTimer = null
  }, 1600)
}

async function launchTask(task: TaskItem, surface?: 'chat' | 'terminal'): Promise<void> {
  if (state.launchingIds.has(task.id)) return
  state.launchingIds.add(task.id)
  updateCardLaunchingButton(task.id, true)
  let succeeded = false
  let fallbackPrompt: { agentLabel: string; reason: string } | null = null
  try {
    const payload: { id: string; surface?: 'chat' | 'terminal' } = { id: task.id }
    if (surface) payload.surface = surface
    const res = await orca.plugin.request('tasks.launch', payload, { timeoutMs: 60000 })
    if (!res.ok) {
      if (surface !== 'terminal' && res.canFallbackToTerminal) {
        const eff = resolveEffectiveLaunchConfig(task.launchConfig, state.launchDefaults)
        const agentId = res.fallbackAgent || eff.agent || ''
        fallbackPrompt = {
          agentLabel: agentId ? shortAgentName(agentId) : 'Agent',
          reason: res.error || ''
        }
        return
      }
      showToast(res.error || '启动失败，可点「复制」手动发送', true)
      return
    }
    succeeded = true
    if (res.tasks) {
      state.tasks = res.tasks
    }
    if (typeof res.revision === 'number') {
      state.boardRevision = Math.max(state.boardRevision, res.revision)
    }
    if (state.configuringTaskId === task.id) {
      state.configuringTaskId = null
    }
    if (state.uiPrefs.collapsed.doing) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, doing: false } })
    }
    state.launchingIds.delete(task.id)
    renderAll()
    const agentLabel = res.task?.lastLaunch?.agent
      ? shortAgentName(res.task.lastLaunch.agent)
      : 'Agent'
    const launchedSurface = res.surface ?? res.task?.lastLaunch?.surface ?? surface ?? 'chat'
    showToast(
      launchedSurface === 'terminal'
        ? `已在当前工作区终端启动 ${agentLabel}`
        : `已在当前工作区启动 ${agentLabel} Chat`
    )
  } catch (err) {
    showToast(err instanceof Error ? err.message : '启动失败，可点「复制」手动发送', true)
  } finally {
    state.launchingIds.delete(task.id)
    if (!succeeded) {
      updateCardLaunchingButton(task.id, false)
    }
  }

  if (fallbackPrompt) {
    const confirmed = await askTerminalFallbackConfirm(
      fallbackPrompt.agentLabel,
      fallbackPrompt.reason
    )
    if (confirmed) {
      await launchTask(task, 'terminal')
    }
  }
}

function updateComposerState(): void {
  const hasContent = Boolean(elComposerTitle.value.trim() || elComposerPrompt.value.trim())
  elComposerSubmit.disabled = !hasContent
}

// Composer vertical resize handle & native textarea resize persistence
function setupComposerResize(): void {
  let dragging = false
  let startY = 0
  let startHeight = DEFAULT_COMPOSER_HEIGHT

  elComposerResizeHandle.addEventListener('pointerdown', (e) => {
    dragging = true
    startY = e.clientY
    startHeight = elComposerPrompt.getBoundingClientRect().height
    elComposerResizeHandle.classList.add('resizing')
    elComposerResizeHandle.setPointerCapture(e.pointerId)
    e.preventDefault()
  })

  elComposerResizeHandle.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const nextHeight = clampComposerHeight(startHeight + (e.clientY - startY))
    lastAppliedComposerHeight = nextHeight
    elComposerPrompt.style.height = `${nextHeight}px`
  })

  const finishDrag = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    elComposerResizeHandle.classList.remove('resizing')
    if (elComposerResizeHandle.hasPointerCapture(e.pointerId)) {
      elComposerResizeHandle.releasePointerCapture(e.pointerId)
    }
    const finalHeight = clampComposerHeight(elComposerPrompt.getBoundingClientRect().height)
    schedulePersistComposerHeight(finalHeight)
  }

  elComposerResizeHandle.addEventListener('pointerup', finishDrag)
  elComposerResizeHandle.addEventListener('pointercancel', finishDrag)

  // Also capture native textarea resize (bottom-right grabber)
  const persistIfResized = () => {
    const current = Math.round(elComposerPrompt.getBoundingClientRect().height)
    if (Math.abs(current - lastAppliedComposerHeight) >= 2) {
      lastAppliedComposerHeight = clampComposerHeight(current)
      schedulePersistComposerHeight(lastAppliedComposerHeight)
    }
  }
  elComposerPrompt.addEventListener('mouseup', persistIfResized)
  elComposerPrompt.addEventListener('pointerup', persistIfResized)
}

// Event Wiring
elProjectSelect.addEventListener('change', () => {
  state.selectedProjectId = elProjectSelect.value
  state.followActiveProject = state.selectedProjectId === activeProjectIdOrInbox()
  state.confirmClearDone = false
  renderAll()
  if (state.archiveOpen) {
    void searchArchive(true)
  }
  void preloadRelevantCatalogs(false)
})

elFilterSelect.addEventListener('change', () => {
  const nextFilter = elFilterSelect.value as StatusFilter
  void saveUiPrefs({ filter: nextFilter })
})

elArchiveToggle.addEventListener('click', () => {
  if (state.archiveOpen) {
    state.archiveOpen = false
    renderArchivePanel()
  } else {
    openArchivePanel(true)
  }
})

elArchiveCloseBtn.addEventListener('click', () => {
  state.archiveOpen = false
  renderArchivePanel()
})

elArchiveSearchInput.addEventListener('input', () => {
  state.archiveQuery = elArchiveSearchInput.value
  if (archiveSearchTimer !== null) window.clearTimeout(archiveSearchTimer)
  archiveSearchTimer = window.setTimeout(() => {
    archiveSearchTimer = null
    void searchArchive(true)
  }, 180)
})

elArchiveSearchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault()
    if (state.archiveQuery) {
      state.archiveQuery = ''
      elArchiveSearchInput.value = ''
      void searchArchive(true)
    } else {
      state.archiveOpen = false
      renderArchivePanel()
    }
  }
})

elArchiveLoadMore.addEventListener('click', () => {
  if (!state.archiveLoading && state.archiveHasMore) {
    void searchArchive(false)
  }
})

elLaunchConfigToggle.addEventListener('click', () => {
  state.configOpen = !state.configOpen
  if (state.configOpen && state.archiveOpen) {
    state.archiveOpen = false
    renderArchivePanel()
  }
  renderLaunchConfig()
  if (state.configOpen) {
    void ensureAgentCatalog(state.launchDefaults.agent, false)
  }
})

elRefreshCatalogBtn.addEventListener('click', () => {
  void preloadRelevantCatalogs(true)
})

elAgentSelect.addEventListener('change', async () => {
  const agent = elAgentSelect.value
  await saveLaunchDefaults({ agent, model: '', effort: '' })
  await ensureAgentCatalog(agent, false)
})

elModelSelect.addEventListener('change', () => {
  const next = nextConfigAfterModelChange(state.launchDefaults, elModelSelect.value)
  void saveLaunchDefaults(next)
})

elEffortSelect.addEventListener('change', () => {
  void saveLaunchDefaults({
    agent: state.launchDefaults.agent,
    model: state.launchDefaults.model,
    effort: elEffortSelect.value
  })
})

elComposerAgentSelect.addEventListener('change', async () => {
  const agent = elComposerAgentSelect.value
  const next: LaunchConfig = { agent, model: '', effort: '' }
  await saveUiPrefs({ composerLaunch: next })
  await ensureAgentCatalog(agent, false)
})

elComposerModelSelect.addEventListener('change', () => {
  const current = getComposerLaunch()
  const next = nextConfigAfterModelChange(current, elComposerModelSelect.value)
  void saveUiPrefs({ composerLaunch: next })
})

elComposerEffortSelect.addEventListener('change', () => {
  const current = getComposerLaunch()
  const next: LaunchConfig = {
    agent: current.agent,
    model: current.model,
    effort: elComposerEffortSelect.value
  }
  void saveUiPrefs({ composerLaunch: next })
})

elComposerLaunchReset.addEventListener('click', async () => {
  await saveUiPrefs({ composerLaunch: null })
  await ensureAgentCatalog(state.launchDefaults.agent, false)
  showToast('已重置为默认启动配置')
})

elComposerPrompt.addEventListener('focus', () => {
  elComposerTitle.classList.remove('hidden')
})

elComposerPrompt.addEventListener('input', () => {
  updateComposerState()
})

elComposerTitle.addEventListener('input', () => {
  updateComposerState()
})

const onComposerKeyDown = (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    void handleCreateTask()
  }
}
elComposerPrompt.addEventListener('keydown', onComposerKeyDown)
elComposerTitle.addEventListener('keydown', onComposerKeyDown)

elComposer.addEventListener('submit', (e) => {
  e.preventDefault()
  void handleCreateTask()
})

orca.plugin.on('board.changed', ({ revision, archiveSummary }) => {
  state.archiveSummary = archiveSummary
  if (revision <= state.boardRevision) {
    // Originating panel already applied this mutation from its RPC response.
    if (document.hidden) {
      pendingHiddenRender.archive = true
    } else {
      renderArchiveToggle()
    }
    return
  }
  void loadBoard()
})

orca.plugin.on('context.changed', ({ context, projects }) => {
  const prevHostId = state.context.hostId ?? null
  const prevProjectId = state.selectedProjectId
  state.context = context
  state.projects = projects
  if (state.followActiveProject) {
    state.selectedProjectId = activeProjectIdOrInbox()
  }
  if (document.hidden) {
    pendingHiddenRender.all = true
  } else {
    renderAll()
    if (state.archiveOpen && state.selectedProjectId !== prevProjectId) {
      void searchArchive(true)
    }
  }
  if ((context.hostId ?? null) !== prevHostId) {
    state.modelsByAgent.clear()
    state.modelsErrorByAgent.clear()
    void preloadRelevantCatalogs(false)
  }
})

orca.plugin.on('launchDefaults.changed', (defaults) => {
  if (launchConfigsEqual(defaults, state.launchDefaults)) return
  state.launchDefaults = defaults
  if (document.hidden) {
    pendingHiddenRender.launch = true
    pendingHiddenRender.composerLaunch = true
    pendingHiddenRender.board = true
    return
  }
  renderLaunchConfig()
  renderComposerLaunchBar()
  if (!state.editingId) renderBoard()
})

orca.plugin.on('uiPrefs.changed', (prefs) => {
  const prev = state.uiPrefs
  if (uiPrefsEqual(prefs, prev)) return
  state.uiPrefs = prefs

  const heightChanged = (prefs.composerHeight ?? null) !== (prev.composerHeight ?? null)
  const filterChanged = prefs.filter !== prev.filter
  const collapsedChanged =
    prefs.collapsed.todo !== prev.collapsed.todo ||
    prefs.collapsed.doing !== prev.collapsed.doing ||
    prefs.collapsed.done !== prev.collapsed.done
  const composerLaunchChanged = !launchConfigNullableEqual(prefs.composerLaunch, prev.composerLaunch)

  if (heightChanged) {
    applyComposerHeight(prefs.composerHeight)
  }
  if (document.hidden) {
    if (filterChanged) pendingHiddenRender.filter = true
    if (composerLaunchChanged) pendingHiddenRender.composerLaunch = true
    if (filterChanged || collapsedChanged) pendingHiddenRender.board = true
    return
  }
  if (filterChanged) renderFilterSelect()
  if (composerLaunchChanged) renderComposerLaunchBar()
  if ((filterChanged || collapsedChanged) && !state.editingId) {
    renderBoard()
  }
})

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    flushHiddenRendersIfVisible()
  }
})

elConfirmCancelBtn.addEventListener('click', () => {
  closeConfirmDialog(false)
})

elConfirmOkBtn.addEventListener('click', () => {
  closeConfirmDialog(true)
})

elConfirmDialog.addEventListener('click', (e) => {
  if (e.target === elConfirmDialog) {
    closeConfirmDialog(false)
  }
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pendingConfirmResolve) {
    e.preventDefault()
    closeConfirmDialog(false)
  }
})

setupComposerResize()

// Boot
void loadBoard().then(() => preloadRelevantCatalogs(false))
