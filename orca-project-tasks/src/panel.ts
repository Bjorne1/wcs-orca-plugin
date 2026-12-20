import {
  ALL_PROJECTS_ID,
  DEFAULT_LAUNCH_DEFAULTS,
  DEFAULT_UI_PREFS,
  INBOX_PROJECT_ID,
  type ActiveContext,
  type LaunchCatalog,
  type LaunchDefaults,
  type ModelOption,
  type ProjectSummary,
  type StatusFilter,
  type TaskItem,
  type TaskStatus,
  type UiPrefs
} from './types'
import './protocol'

const STATUS_META: Record<TaskStatus, { label: string; empty: string }> = {
  todo: { label: '待办', empty: '还没有待办提示词，在上方写一条吧' },
  doing: { label: '进行中', empty: '暂无进行中的任务' },
  done: { label: '已完成', empty: '还没有已完成的任务' }
}

const SECTION_ORDER: readonly TaskStatus[] = ['todo', 'doing', 'done']

interface PanelState {
  context: ActiveContext
  projects: ProjectSummary[]
  tasks: TaskItem[]
  selectedProjectId: string
  followActiveProject: boolean
  launchDefaults: LaunchDefaults
  uiPrefs: UiPrefs
  catalog: LaunchCatalog | null
  catalogLoading: boolean
  configOpen: boolean
  editingId: string | null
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
  selectedProjectId: INBOX_PROJECT_ID,
  followActiveProject: true,
  launchDefaults: { ...DEFAULT_LAUNCH_DEFAULTS },
  uiPrefs: {
    filter: DEFAULT_UI_PREFS.filter,
    collapsed: { ...DEFAULT_UI_PREFS.collapsed }
  },
  catalog: null,
  catalogLoading: false,
  configOpen: false,
  editingId: null,
  expandedIds: new Set(),
  launchingIds: new Set(),
  copiedId: null,
  confirmClearDone: false,
  draggingId: null
}

const elProjectSelect = document.getElementById('project-select') as HTMLSelectElement
const elFilterSelect = document.getElementById('filter-select') as HTMLSelectElement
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
const elComposerHint = document.getElementById('composer-hint') as HTMLSpanElement
const elComposerSubmit = document.getElementById('composer-submit') as HTMLButtonElement
const elBoard = document.getElementById('board') as HTMLElement
const elToast = document.getElementById('toast') as HTMLElement

let toastTimer: number | null = null
let copyTimer: number | null = null
let clearDoneTimer: number | null = null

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

function tasksByStatus(status: TaskStatus): TaskItem[] {
  return visibleTasks()
    .filter((t) => t.status === status)
    .sort((a, b) => {
      if (status === 'todo' && a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return a.order - b.order || b.updatedAt - a.updatedAt
    })
}

function taskPromptForCopy(task: TaskItem): string {
  return task.prompt.trim() || task.title.trim()
}

function autoResizeTextarea(textarea: HTMLTextAreaElement): void {
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(160, Math.max(40, textarea.scrollHeight))}px`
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

function renderFilterSelect(): void {
  const items = visibleTasks()
  const todoCount = items.filter((t) => t.status === 'todo').length
  const doingCount = items.filter((t) => t.status === 'doing').length
  const doneCount = items.filter((t) => t.status === 'done').length
  const total = items.length

  const labels: Record<StatusFilter, string> = {
    all: `全部 (${total})`,
    todo: `待办 (${todoCount})`,
    doing: `进行中 (${doingCount})`,
    done: `已完成 (${doneCount})`
  }

  for (const opt of Array.from(elFilterSelect.options)) {
    const val = opt.value as StatusFilter
    if (labels[val]) opt.textContent = labels[val]
  }
  elFilterSelect.value = state.uiPrefs.filter
}

function selectedModelOption(): ModelOption | null {
  const models = state.catalog?.models ?? []
  if (state.launchDefaults.model) {
    const exact = models.find((m) => m.id === state.launchDefaults.model)
    if (exact) return exact
  }
  return models.find((m) => m.isDefault) ?? models[0] ?? null
}

function shortAgentName(agentId: string): string {
  const found = state.catalog?.agents.find((a) => a.id === agentId)
  if (found) return found.name
  return agentId
}

function renderLaunchConfig(): void {
  elLaunchConfigPanel.classList.toggle('hidden', !state.configOpen)
  elLaunchConfigToggle.classList.toggle('active', state.configOpen)
  elLaunchConfigToggle.setAttribute('aria-expanded', String(state.configOpen))

  const activeAgent = state.launchDefaults.agent || state.catalog?.selectedAgent || ''
  const parts: string[] = []
  if (activeAgent) parts.push(shortAgentName(activeAgent))
  if (state.launchDefaults.effort) parts.push(state.launchDefaults.effort)
  elLaunchConfigSummary.textContent = parts.length > 0 ? parts.join(' · ') : '启动设置'

  if (state.catalogLoading) {
    elLaunchConfigStatus.textContent = '正在读取本机 Orca Agent 与模型列表…'
    elLaunchConfigStatus.classList.remove('hidden')
  } else if (state.catalog && !state.catalog.available) {
    elLaunchConfigStatus.textContent =
      state.catalog.error || '未能读取本地 Agent 列表，可直接使用任务卡片上的「复制」按钮。'
    elLaunchConfigStatus.classList.remove('hidden')
  } else if (state.catalog?.modelsError) {
    elLaunchConfigStatus.textContent = `模型列表读取失败：${state.catalog.modelsError}`
    elLaunchConfigStatus.classList.remove('hidden')
  } else {
    elLaunchConfigStatus.classList.add('hidden')
  }

  // Agent select
  elAgentSelect.replaceChildren()
  const agents = state.catalog?.agents ?? []
  if (agents.length === 0) {
    const opt = document.createElement('option')
    opt.value = state.launchDefaults.agent || ''
    opt.textContent = state.launchDefaults.agent || (state.catalogLoading ? '加载中…' : '自动（Orca 默认）')
    elAgentSelect.appendChild(opt)
    elAgentSelect.disabled = state.catalogLoading
  } else {
    elAgentSelect.disabled = false
    const autoOpt = document.createElement('option')
    const defaultAgent = agents.find((a) => a.isDefault)
    autoOpt.value = ''
    autoOpt.textContent = defaultAgent ? `自动 (${defaultAgent.name})` : '自动'
    elAgentSelect.appendChild(autoOpt)

    for (const agent of agents) {
      const opt = document.createElement('option')
      opt.value = agent.id
      opt.textContent = agent.isDefault ? `${agent.name} · 默认` : agent.name
      elAgentSelect.appendChild(opt)
    }
    elAgentSelect.value = agents.some((a) => a.id === state.launchDefaults.agent)
      ? state.launchDefaults.agent
      : ''
  }

  // Model select
  elModelSelect.replaceChildren()
  const models = state.catalog?.models ?? []
  const defaultModel = models.find((m) => m.isDefault)
  const modelAutoOpt = document.createElement('option')
  modelAutoOpt.value = ''
  modelAutoOpt.textContent = defaultModel ? `跟随默认 (${defaultModel.label})` : '跟随 Agent 默认'
  elModelSelect.appendChild(modelAutoOpt)

  for (const model of models) {
    const opt = document.createElement('option')
    opt.value = model.id
    opt.textContent = model.label
    elModelSelect.appendChild(opt)
  }
  if (state.launchDefaults.model && !models.some((m) => m.id === state.launchDefaults.model)) {
    const customOpt = document.createElement('option')
    customOpt.value = state.launchDefaults.model
    customOpt.textContent = state.launchDefaults.model
    elModelSelect.appendChild(customOpt)
  }
  elModelSelect.value = state.launchDefaults.model
  elModelSelect.disabled = state.catalogLoading && models.length === 0

  // Effort select
  elEffortSelect.replaceChildren()
  const activeModel = selectedModelOption()
  const efforts = activeModel?.efforts ?? []
  const effortAutoOpt = document.createElement('option')
  effortAutoOpt.value = ''
  effortAutoOpt.textContent = activeModel?.defaultEffort
    ? `跟随模型默认 (${activeModel.defaultEffort})`
    : '跟随模型默认'
  elEffortSelect.appendChild(effortAutoOpt)

  for (const eff of efforts) {
    const opt = document.createElement('option')
    opt.value = eff.value
    opt.textContent = eff.label
    elEffortSelect.appendChild(opt)
  }
  if (state.launchDefaults.effort && !efforts.some((e) => e.value === state.launchDefaults.effort)) {
    const customOpt = document.createElement('option')
    customOpt.value = state.launchDefaults.effort
    customOpt.textContent = state.launchDefaults.effort
    elEffortSelect.appendChild(customOpt)
  }
  elEffortSelect.value = state.launchDefaults.effort
  elEffortSelect.disabled = efforts.length === 0 && !state.launchDefaults.effort
}

function buildEditForm(task: TaskItem): HTMLElement {
  const form = document.createElement('form')
  form.className = 'edit-form'

  const titleInput = document.createElement('input')
  titleInput.className = 'edit-input'
  titleInput.type = 'text'
  titleInput.maxLength = 160
  titleInput.placeholder = '标题（选填）'
  titleInput.value = task.title

  const promptArea = document.createElement('textarea')
  promptArea.className = 'edit-textarea'
  promptArea.placeholder = '任务提示词'
  promptArea.value = task.prompt

  const actions = document.createElement('div')
  actions.className = 'edit-actions'

  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'action-btn'
  cancelBtn.textContent = '取消'
  cancelBtn.addEventListener('click', () => {
    state.editingId = null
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
        prompt: nextPrompt
      })
      state.tasks = res.tasks
      state.editingId = null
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
      renderBoard()
    }
  }
  titleInput.addEventListener('keydown', onKeyDown)
  promptArea.addEventListener('keydown', onKeyDown)

  actions.append(cancelBtn, saveBtn)
  form.append(titleInput, promptArea, actions)

  queueMicrotask(() => {
    promptArea.focus()
    promptArea.setSelectionRange(promptArea.value.length, promptArea.value.length)
  })
  return form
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

  card.draggable = true
  card.addEventListener('dragstart', (e) => {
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
    clearDropIndicators()
    card.classList.add(before ? 'drop-before' : 'drop-after')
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
    checkBtn.title = task.status === 'done' ? '取消完成，移回待办' : '勾选标记为已完成'
    checkBtn.setAttribute('aria-label', checkBtn.title)
    checkBtn.appendChild(createSvg('M20 6L9 17l-5-5'))
    checkBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const nextStatus: TaskStatus = task.status === 'done' ? 'todo' : 'done'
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
    state.editingId = task.id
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
  if (task.status === 'doing' && task.lastLaunch?.agent) {
    const launchPill = document.createElement('span')
    launchPill.className = 'meta-pill accent'
    const labelParts = [shortAgentName(task.lastLaunch.agent)]
    if (task.lastLaunch.effort) labelParts.push(task.lastLaunch.effort)
    launchPill.textContent = labelParts.join(' · ')
    if (task.lastLaunch.model) launchPill.title = task.lastLaunch.model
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

  const actions = document.createElement('div')
  actions.className = 'card-actions'

  const leftActions = document.createElement('div')
  leftActions.className = 'card-actions-left'

  if (task.status === 'todo') {
    const launchBtn = document.createElement('button')
    launchBtn.type = 'button'
    launchBtn.className = 'action-btn launch-btn'
    const launching = state.launchingIds.has(task.id)
    launchBtn.disabled = launching
    launchBtn.title = '在当前工作区新开 Chat 发送提示词，并移入进行中'
    launchBtn.appendChild(createSvg('M6 4l14 8-14 8V4z'))
    const label = document.createElement('span')
    label.textContent = launching ? '启动中…' : '启动'
    launchBtn.appendChild(label)
    launchBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void launchTask(task)
    })
    leftActions.appendChild(launchBtn)
  }

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  const isCopied = state.copiedId === task.id
  copyBtn.className = isCopied ? 'action-btn copied' : 'action-btn'
  copyBtn.title = '复制提示词到剪贴板'
  copyBtn.appendChild(
    createSvg(
      isCopied
        ? 'M20 6L9 17l-5-5'
        : 'M8 8H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2M10 4h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'
    )
  )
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
    pinBtn.appendChild(createSvg('M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'))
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
    state.editingId = task.id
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
  elBoard.querySelectorAll('.drop-before, .drop-after, .drag-over').forEach((node) => {
    node.classList.remove('drop-before', 'drop-after', 'drag-over')
  })
}

function bindDropTarget(target: HTMLElement, status: TaskStatus): void {
  target.addEventListener('dragover', (e) => {
    if (!state.draggingId) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    clearDropIndicators()
    target.classList.add('drag-over')
  })
  target.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && target.contains(e.relatedTarget as Node)) return
    target.classList.remove('drag-over')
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

function renderBoard(): void {
  elBoard.replaceChildren()
  const filter = state.uiPrefs.filter
  const statusesToShow: readonly TaskStatus[] =
    filter === 'all' ? SECTION_ORDER : [filter]

  for (const status of statusesToShow) {
    const items = tasksByStatus(status)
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

    section.appendChild(list)
    elBoard.appendChild(section)
  }
}

function renderAll(): void {
  renderProjectSelect()
  renderFilterSelect()
  renderLaunchConfig()
  renderBoard()
}

async function loadBoard(): Promise<void> {
  try {
    const snapshot = await orca.plugin.request('board.get')
    state.context = snapshot.context
    state.projects = snapshot.projects
    state.tasks = snapshot.tasks
    state.launchDefaults = snapshot.launchDefaults
    state.uiPrefs = snapshot.uiPrefs
    if (state.followActiveProject) {
      state.selectedProjectId = activeProjectIdOrInbox()
    }
    renderAll()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '加载任务看板失败', true)
  }
}

async function loadCatalog(agent?: string, refresh = false): Promise<void> {
  state.catalogLoading = true
  renderLaunchConfig()
  try {
    // Orca's plugin.request strictly validates JSON: never pass keys whose value is `undefined`.
    const payload: { agent?: string; refresh?: boolean } = {}
    if (agent) payload.agent = agent
    if (refresh) payload.refresh = true
    state.catalog = await orca.plugin.request('launch.catalog', payload)
  } catch (err) {
    state.catalog = {
      available: false,
      error: err instanceof Error ? err.message : '获取 Agent 列表失败',
      agents: [],
      selectedAgent: agent || state.launchDefaults.agent || '',
      models: [],
      modelsError: null
    }
  } finally {
    state.catalogLoading = false
    renderLaunchConfig()
  }
}

async function saveLaunchDefaults(next: LaunchDefaults): Promise<void> {
  state.launchDefaults = next
  renderLaunchConfig()
  try {
    state.launchDefaults = await orca.plugin.request('launch.saveDefaults', next)
    renderLaunchConfig()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '保存启动配置失败', true)
  }
}

async function saveUiPrefs(patch: Partial<UiPrefs>): Promise<void> {
  state.uiPrefs = {
    filter: patch.filter ?? state.uiPrefs.filter,
    collapsed: {
      ...state.uiPrefs.collapsed,
      ...(patch.collapsed ?? {})
    }
  }
  renderFilterSelect()
  renderBoard()
  try {
    state.uiPrefs = await orca.plugin.request('ui.savePrefs', patch)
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

async function handleCreateTask(): Promise<void> {
  const title = elComposerTitle.value.trim()
  const prompt = elComposerPrompt.value
  if (!title && !prompt.trim()) return

  elComposerSubmit.disabled = true
  try {
    const res = await orca.plugin.request('tasks.create', {
      projectId: targetCreateProjectId(),
      title,
      prompt,
      placement: 'top'
    })
    state.tasks = res.tasks
    elComposerTitle.value = ''
    elComposerPrompt.value = ''
    elComposerTitle.classList.add('hidden')
    autoResizeTextarea(elComposerPrompt)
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
    if (status === 'doing' && state.uiPrefs.collapsed.doing) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, doing: false } })
    }
    renderAll()
    if (status === 'done') {
      showToast('已标记为已完成')
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '更新状态失败', true)
  }
}

async function reorderTask(id: string, targetStatus: TaskStatus, targetIndex: number): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.reorder', { id, targetStatus, targetIndex })
    state.tasks = res.tasks
    renderAll()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '排序失败', true)
  }
}

async function removeTask(id: string): Promise<void> {
  try {
    const res = await orca.plugin.request('tasks.delete', { id })
    state.tasks = res.tasks
    if (state.editingId === id) state.editingId = null
    renderAll()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除失败', true)
  }
}

async function handleClearDone(): Promise<void> {
  if (!state.confirmClearDone) {
    state.confirmClearDone = true
    renderBoard()
    if (clearDoneTimer !== null) window.clearTimeout(clearDoneTimer)
    clearDoneTimer = window.setTimeout(() => {
      state.confirmClearDone = false
      clearDoneTimer = null
      renderBoard()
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
  state.copiedId = task.id
  renderBoard()
  showToast('已复制提示词')
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    if (state.copiedId === task.id) {
      state.copiedId = null
      renderBoard()
    }
    copyTimer = null
  }, 1600)
}

async function launchTask(task: TaskItem): Promise<void> {
  if (state.launchingIds.has(task.id)) return
  state.launchingIds.add(task.id)
  renderBoard()
  try {
    const payload: { id: string; agent?: string; model?: string; effort?: string } = {
      id: task.id
    }
    if (state.launchDefaults.agent) payload.agent = state.launchDefaults.agent
    if (state.launchDefaults.model) payload.model = state.launchDefaults.model
    if (state.launchDefaults.effort) payload.effort = state.launchDefaults.effort

    const res = await orca.plugin.request('tasks.launch', payload, { timeoutMs: 60000 })
    if (!res.ok) {
      showToast(res.error || '启动失败，可点「复制」手动发送', true)
      return
    }
    if (res.tasks) {
      state.tasks = res.tasks
    }
    if (state.uiPrefs.collapsed.doing) {
      await saveUiPrefs({ collapsed: { ...state.uiPrefs.collapsed, doing: false } })
    }
    renderAll()
    const agentLabel = res.task?.lastLaunch?.agent ? shortAgentName(res.task.lastLaunch.agent) : 'Agent'
    showToast(`已在当前工作区启动 ${agentLabel} Chat`)
  } catch (err) {
    showToast(err instanceof Error ? err.message : '启动失败，可点「复制」手动发送', true)
  } finally {
    state.launchingIds.delete(task.id)
    renderBoard()
  }
}

function updateComposerState(): void {
  const hasContent = Boolean(elComposerTitle.value.trim() || elComposerPrompt.value.trim())
  elComposerSubmit.disabled = !hasContent
}

// Event Wiring
elProjectSelect.addEventListener('change', () => {
  state.selectedProjectId = elProjectSelect.value
  state.followActiveProject = state.selectedProjectId === activeProjectIdOrInbox()
  state.confirmClearDone = false
  renderAll()
})

elFilterSelect.addEventListener('change', () => {
  const nextFilter = elFilterSelect.value as StatusFilter
  void saveUiPrefs({ filter: nextFilter })
})

elLaunchConfigToggle.addEventListener('click', () => {
  state.configOpen = !state.configOpen
  renderLaunchConfig()
  if (state.configOpen && !state.catalog && !state.catalogLoading) {
    void loadCatalog(state.launchDefaults.agent || undefined, false)
  }
})

elRefreshCatalogBtn.addEventListener('click', () => {
  void loadCatalog(state.launchDefaults.agent || undefined, true)
})

elAgentSelect.addEventListener('change', async () => {
  const agent = elAgentSelect.value
  await saveLaunchDefaults({ agent, model: '', effort: '' })
  await loadCatalog(agent || undefined, false)
})

elModelSelect.addEventListener('change', () => {
  const model = elModelSelect.value
  const candidateModel = (state.catalog?.models ?? []).find((m) => m.id === model)
  const validEffort =
    !state.launchDefaults.effort ||
    !candidateModel ||
    candidateModel.efforts.some((e) => e.value === state.launchDefaults.effort)
  void saveLaunchDefaults({
    agent: state.launchDefaults.agent,
    model,
    effort: validEffort ? state.launchDefaults.effort : ''
  })
})

elEffortSelect.addEventListener('change', () => {
  void saveLaunchDefaults({
    agent: state.launchDefaults.agent,
    model: state.launchDefaults.model,
    effort: elEffortSelect.value
  })
})

elComposerPrompt.addEventListener('focus', () => {
  elComposerTitle.classList.remove('hidden')
})

elComposerPrompt.addEventListener('input', () => {
  autoResizeTextarea(elComposerPrompt)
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

orca.plugin.on('board.changed', ({ tasks }) => {
  state.tasks = tasks
  renderAll()
})

orca.plugin.on('context.changed', ({ context, projects }) => {
  state.context = context
  state.projects = projects
  if (state.followActiveProject) {
    state.selectedProjectId = activeProjectIdOrInbox()
  }
  renderAll()
})

orca.plugin.on('launchDefaults.changed', (defaults) => {
  state.launchDefaults = defaults
  renderLaunchConfig()
})

orca.plugin.on('uiPrefs.changed', (prefs) => {
  state.uiPrefs = prefs
  renderFilterSelect()
  renderBoard()
})

// Boot
void loadBoard().then(() => loadCatalog(state.launchDefaults.agent || undefined, false))
