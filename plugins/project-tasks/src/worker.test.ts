import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { resetCliRunnerForTests, setCliRunnerForTests } from './worker'

afterEach(() => {
  resetCliRunnerForTests()
})

function createMockHost() {
  return mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            project: 'demo-repo',
            projectId: 'proj-demo',
            path: 'D:/code/demo-repo',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'proj-demo',
            name: 'demo-repo',
            kind: 'git',
            hostId: 'local',
            path: 'D:/code/demo-repo'
          }
        ],
        truncated: false
      }
    }
  })
}

test('resolves active project, persists tasks, and broadcasts changes', async () => {
  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  const initial = await worker.request('board.get')
  assert.equal(initial.context.projectId, 'proj-demo')
  assert.equal(initial.context.projectName, 'demo-repo')
  assert.equal(initial.projects.length, 1)
  assert.equal(initial.tasks.length, 0)

  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    title: '重构鉴权中间件',
    prompt: '请先检查现有 session 校验逻辑，再抽离为独立中间件'
  })
  assert.equal(created.task.status, 'todo')
  assert.equal(created.tasks.length, 1)

  const done = await worker.request('tasks.update', {
    id: created.task.id,
    status: 'done'
  })
  assert.equal(done.task.status, 'done')

  const cleared = await worker.request('tasks.clearDone', { projectId: 'proj-demo' })
  assert.equal(cleared.removed, 1)
  assert.equal(cleared.tasks.length, 0)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reads agent catalog and launches Chat with configured agent, model, and effort', async () => {
  const calls: string[][] = []
  setCliRunnerForTests(async (args) => {
    calls.push([...args])
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agents: [
              { id: 'claude', name: 'Claude', default: false },
              { id: 'codex', name: 'Codex', default: true }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'models') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agent: 'claude',
            models: [
              {
                id: 'claude-sonnet',
                label: 'Claude Sonnet',
                isDefault: true,
                defaultEffort: 'medium',
                efforts: [
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' }
                ]
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            outcome: { kind: 'chat', sessionId: 'sess-123' }
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  await worker.request('launch.saveDefaults', {
    agent: 'claude',
    model: '',
    effort: 'high'
  })

  const catalog = await worker.request('launch.catalog', { agent: 'claude' })
  assert.equal(catalog.available, true)
  assert.equal(catalog.selectedAgent, 'claude')
  assert.equal(catalog.models[0]?.id, 'claude-sonnet')

  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    prompt: '补充任务看板的单元测试'
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  assert.equal(launched.task?.status, 'doing')
  assert.equal(launched.task?.lastLaunch?.agent, 'claude')
  assert.equal(launched.task?.lastLaunch?.model, 'claude-sonnet')
  assert.equal(launched.task?.lastLaunch?.effort, 'high')
  assert.equal(launched.sessionId, 'sess-123')

  const launchArgs = calls.find((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.ok(launchArgs)
  assert.ok(launchArgs.includes('--surface'))
  assert.ok(launchArgs.includes('chat'))
  assert.ok(launchArgs.includes('--model'))
  assert.ok(launchArgs.includes('claude-sonnet'))
  assert.ok(launchArgs.includes('--effort'))
  assert.ok(launchArgs.includes('high'))
  assert.ok(launchArgs.includes('--focus'))

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('broadcasts context.changed when workspace.changed fires', async () => {
  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'ws-1',
      branch: 'main',
      displayName: 'main',
      terminals: []
    }
  })

  assert.ok(worker.posts.some((p) => p.event === 'context.changed'))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
