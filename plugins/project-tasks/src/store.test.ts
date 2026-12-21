import { assert, describe, test } from 'orca/testing'
import {
  clearDoneTasks,
  createTask,
  deleteTask,
  displayTitle,
  launchPromptText,
  normalizeStoredTasks,
  normalizeUiPrefs,
  reorderTask,
  resolveEffectiveLaunchConfig,
  updateTask
} from './store'
import { ALL_PROJECTS_ID, type TaskItem } from './types'

describe('store', () => {
  test('creates tasks at top of todo bucket and derives display title from first line', () => {
    let tasks: TaskItem[] = []
    const r1 = createTask(tasks, { id: 't1', projectId: 'proj-a', prompt: '第一行提示词\n第二行细节', now: 100 })
    tasks = r1.tasks
    assert.equal(r1.task.status, 'todo')
    assert.equal(displayTitle(r1.task), '第一行提示词')
    assert.equal(launchPromptText(r1.task), '第一行提示词\n第二行细节')

    const r2 = createTask(tasks, { id: 't2', projectId: 'proj-a', title: '修复登录', prompt: '检查 OAuth 回调', now: 200 })
    tasks = r2.tasks
    const todoIds = tasks.filter((t) => t.status === 'todo').map((t) => t.id)
    assert.deepEqual(todoIds, ['t2', 't1'])
  })

  test('moves tasks across todo -> doing -> done and supports reordering', () => {
    let tasks: TaskItem[] = []
    tasks = createTask(tasks, { id: 'a', projectId: 'p1', prompt: 'A', now: 1 }).tasks
    tasks = createTask(tasks, { id: 'b', projectId: 'p1', prompt: 'B', now: 2 }).tasks
    tasks = createTask(tasks, { id: 'c', projectId: 'p1', prompt: 'C', now: 3 }).tasks
    // order: c(0), b(1), a(2)

    // Reorder within todo: move a to index 0
    const reordered = reorderTask(tasks, { id: 'a', targetStatus: 'todo', targetIndex: 0, now: 4 })
    tasks = reordered.tasks
    assert.deepEqual(
      tasks.filter((t) => t.status === 'todo').map((t) => t.id),
      ['a', 'c', 'b']
    )

    // Move c to doing via updateTask
    const doing = updateTask(tasks, { id: 'c', status: 'doing', now: 5 })
    tasks = doing.tasks
    assert.equal(doing.task.status, 'doing')
    assert.equal(doing.task.startedAt, 5)
    assert.equal(doing.task.completedAt, null)

    // Complete c via updateTask
    const done = updateTask(tasks, { id: 'c', status: 'done', now: 6 })
    tasks = done.tasks
    assert.equal(done.task.status, 'done')
    assert.equal(done.task.completedAt, 6)

    // Drag b directly into done at index 0
    const dragged = reorderTask(tasks, { id: 'b', targetStatus: 'done', targetIndex: 0, now: 7 })
    tasks = dragged.tasks
    assert.deepEqual(
      tasks.filter((t) => t.status === 'done').map((t) => t.id),
      ['b', 'c']
    )
  })

  test('clears done tasks scoped by project or all projects', () => {
    let tasks: TaskItem[] = []
    tasks = createTask(tasks, { id: 'a1', projectId: 'p1', prompt: 'A1', now: 1 }).tasks
    tasks = updateTask(tasks, { id: 'a1', status: 'done', now: 2 }).tasks
    tasks = createTask(tasks, { id: 'b1', projectId: 'p2', prompt: 'B1', now: 3 }).tasks
    tasks = updateTask(tasks, { id: 'b1', status: 'done', now: 4 }).tasks
    tasks = createTask(tasks, { id: 'a2', projectId: 'p1', prompt: 'A2', now: 5 }).tasks

    const clearedP1 = clearDoneTasks(tasks, 'p1')
    assert.equal(clearedP1.removed, 1)
    assert.deepEqual(clearedP1.tasks.map((t) => t.id), ['a2', 'b1'])

    const clearedAll = clearDoneTasks(tasks, ALL_PROJECTS_ID)
    assert.equal(clearedAll.removed, 2)
    assert.deepEqual(clearedAll.tasks.map((t) => t.id), ['a2'])
  })

  test('pins todo tasks ahead of unpinned tasks even when new tasks are added', () => {
    let tasks: TaskItem[] = []
    tasks = createTask(tasks, { id: 't1', projectId: 'p1', prompt: 'T1', now: 1 }).tasks
    tasks = createTask(tasks, { id: 't2', projectId: 'p1', prompt: 'T2', now: 2 }).tasks
    // Pin t1 -> moves ahead of t2
    tasks = updateTask(tasks, { id: 't1', pinned: true, now: 3 }).tasks
    // Add t3 -> goes to top of unpinned, still below pinned t1
    tasks = createTask(tasks, { id: 't3', projectId: 'p1', prompt: 'T3', now: 4 }).tasks
    assert.deepEqual(
      tasks.filter((t) => t.status === 'todo').map((t) => t.id),
      ['t1', 't3', 't2']
    )
    // Unpin t1 -> moves to top of unpinned
    tasks = updateTask(tasks, { id: 't1', pinned: false, now: 5 }).tasks
    assert.equal(tasks.find((t) => t.id === 't1')?.pinned, false)
  })

  test('deletes tasks and tolerates malformed storage entries', () => {
    const normalized = normalizeStoredTasks({
      version: 1,
      tasks: [
        { id: 'ok', projectId: 'p1', title: '', prompt: 'hello', status: 'todo', order: 0, createdAt: 1, updatedAt: 1 },
        { id: 'empty', projectId: 'p1', title: '', prompt: '   ', status: 'todo', order: 1 },
        null
      ]
    })
    assert.equal(normalized.length, 1)
    assert.equal(normalized[0]?.id, 'ok')
    assert.deepEqual(deleteTask(normalized, 'ok'), [])
  })

  test('stores and updates per-task launchConfig and supports done -> doing transition', () => {
    let tasks: TaskItem[] = []
    const created = createTask(tasks, {
      id: 't1',
      projectId: 'p1',
      prompt: '用 Codex 检查脚本',
      launchConfig: { agent: 'codex', model: 'gpt-5.3-codex', effort: 'high' },
      now: 10
    })
    tasks = created.tasks
    assert.deepEqual(created.task.launchConfig, {
      agent: 'codex',
      model: 'gpt-5.3-codex',
      effort: 'high'
    })

    // Update launchConfig
    const updated = updateTask(tasks, {
      id: 't1',
      launchConfig: { agent: 'claude', model: 'claude-sonnet', effort: 'medium' },
      now: 20
    })
    tasks = updated.tasks
    assert.deepEqual(updated.task.launchConfig, {
      agent: 'claude',
      model: 'claude-sonnet',
      effort: 'medium'
    })

    // todo -> doing -> done -> doing
    tasks = updateTask(tasks, { id: 't1', status: 'doing', now: 30 }).tasks
    tasks = updateTask(tasks, { id: 't1', status: 'done', now: 40 }).tasks
    const reopened = updateTask(tasks, { id: 't1', status: 'doing', now: 50 })
    assert.equal(reopened.task.status, 'doing')
    assert.equal(reopened.task.startedAt, 50)
    assert.equal(reopened.task.completedAt, null)
  })

  test('resolves effective launch config without leaking model/effort across agents', () => {
    const defaults = { agent: 'claude', model: 'claude-opus', effort: 'high' }

    // Legacy task without launchConfig falls back to global defaults
    assert.deepEqual(resolveEffectiveLaunchConfig(null, defaults), defaults)

    // Task overrides only agent -> should NOT inherit claude's model/effort
    assert.deepEqual(
      resolveEffectiveLaunchConfig({ agent: 'codex', model: '', effort: '' }, defaults),
      { agent: 'codex', model: '', effort: '' }
    )

    // Task overrides model under same agent -> should NOT inherit old model's effort
    assert.deepEqual(
      resolveEffectiveLaunchConfig({ agent: 'claude', model: 'claude-haiku', effort: '' }, defaults),
      { agent: 'claude', model: 'claude-haiku', effort: '' }
    )

    // Task explicitly specifies all fields
    assert.deepEqual(
      resolveEffectiveLaunchConfig({ agent: 'codex', model: 'gpt-5', effort: 'medium' }, defaults),
      { agent: 'codex', model: 'gpt-5', effort: 'medium' }
    )
  })

  test('normalizes uiPrefs composerLaunch and clamps composerHeight', () => {
    const prefs = normalizeUiPrefs({
      filter: 'todo',
      collapsed: { todo: false, doing: true, done: true },
      composerLaunch: { agent: 'codex', model: 'gpt-5', effort: 'low' },
      composerHeight: 999
    })
    assert.deepEqual(prefs.composerLaunch, { agent: 'codex', model: 'gpt-5', effort: 'low' })
    assert.equal(prefs.composerHeight, 480)

    const resetPrefs = normalizeUiPrefs({
      composerLaunch: null,
      composerHeight: 20
    })
    assert.equal(resetPrefs.composerLaunch, null)
    assert.equal(resetPrefs.composerHeight, 80)
  })
})
