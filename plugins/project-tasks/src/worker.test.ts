import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import {
  environmentFromHostId,
  resetCliRunnerForTests,
  setCliRunnerForTests,
  worktreeSelectorFromContext
} from './worker'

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

test('launches task using per-task launchConfig instead of global defaults', async () => {
  const calls: string[][] = []
  setCliRunnerForTests(async (args) => {
    calls.push([...args])
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: 'sess-codex' } }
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
    model: 'claude-sonnet',
    effort: 'high'
  })

  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    prompt: '用 Codex 检查构建脚本',
    launchConfig: { agent: 'codex', model: 'gpt-5.3-codex', effort: 'medium' }
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  assert.equal(launched.task?.lastLaunch?.agent, 'codex')
  assert.equal(launched.task?.lastLaunch?.model, 'gpt-5.3-codex')
  assert.equal(launched.task?.lastLaunch?.effort, 'medium')

  const launchArgs = calls.find((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.ok(launchArgs)
  assert.equal(launchArgs[launchArgs.indexOf('--agent') + 1], 'codex')
  assert.equal(launchArgs[launchArgs.indexOf('--model') + 1], 'gpt-5.3-codex')
  assert.equal(launchArgs[launchArgs.indexOf('--effort') + 1], 'medium')

  await worker.deactivate()
})

test('resolves bare composite/wt2 worktree ids and falls back to active worktree via CLI', async () => {
  assert.equal(
    worktreeSelectorFromContext({
      workspaceId: '12f09ac9-df68-410c-a2a7-fc66bff174ab::D:/wcs_project/wcs-orca-plugin',
      workspacePath: null,
      workspaceName: 'main',
      branch: 'main',
      projectId: 'p1',
      projectName: 'wcs-orca-plugin'
    }),
    'id:12f09ac9-df68-410c-a2a7-fc66bff174ab::D:/wcs_project/wcs-orca-plugin'
  )

  assert.equal(
    worktreeSelectorFromContext({
      workspaceId: 'wt2:local:d94f5797-4939-4c56-b78f-528c7728585d',
      workspacePath: null,
      workspaceName: 'main',
      branch: 'main',
      projectId: 'p1',
      projectName: 'wcs-orca-plugin'
    }),
    'identity:wt2:local:d94f5797-4939-4c56-b78f-528c7728585d'
  )

  // Simulate host returning null context while Orca CLI knows the active worktree
  const calls: string[][] = []
  setCliRunnerForTests(async (args) => {
    calls.push([...args])
    if (args[0] === 'worktree' && args[1] === 'show') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: 'repo-1::D:/code/demo-repo',
              identity: { key: 'wt2:local:abc-123' },
              path: 'D:/code/demo-repo'
            }
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: 'sess-active' } }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const emptyContextHost = mockHost({
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host: emptyContextHost })
  await worker.request('launch.saveDefaults', { agent: 'claude', model: 'claude-sonnet', effort: '' })
  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    prompt: '测试 active worktree 兜底'
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  const launchArgs = calls.find((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.ok(launchArgs)
  assert.equal(launchArgs[launchArgs.indexOf('--worktree') + 1], 'identity:wt2:local:abc-123')

  await worker.deactivate()
})

test('persists and resets composerLaunch and composerHeight in uiPrefs', async () => {
  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  const saved = await worker.request('ui.savePrefs', {
    composerLaunch: { agent: 'codex', model: 'gpt-5', effort: 'high' },
    composerHeight: 140
  })
  assert.deepEqual(saved.composerLaunch, { agent: 'codex', model: 'gpt-5', effort: 'high' })
  assert.equal(saved.composerHeight, 140)

  const reset = await worker.request('ui.savePrefs', {
    composerLaunch: null
  })
  assert.equal(reset.composerLaunch, null)
  assert.equal(reset.composerHeight, 140)

  await worker.deactivate()
})

test('passes --environment for WSL runtime workspaces and strips runtime prefix from selectors', async () => {
  assert.equal(environmentFromHostId('local'), undefined)
  assert.equal(environmentFromHostId('ssh:ssh-123'), undefined)
  assert.equal(environmentFromHostId('runtime:wsl%3Aubuntu'), 'wsl:ubuntu')
  assert.equal(environmentFromHostId('wsl:ubuntu'), 'wsl:ubuntu')

  assert.equal(
    worktreeSelectorFromContext({
      workspaceId: 'runtime:wsl%3Aubuntu::repo-1::/home/wcs/app',
      workspacePath: null,
      workspaceName: 'main',
      branch: 'main',
      projectId: 'p1',
      projectName: 'app',
      hostId: 'runtime:wsl%3Aubuntu'
    }),
    'id:repo-1::/home/wcs/app'
  )

  const calls: string[][] = []
  setCliRunnerForTests(async (args) => {
    calls.push([...args])
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { agents: [{ id: 'claude', name: 'Claude', default: true }] }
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
            models: [{ id: 'claude-sonnet', label: 'Claude Sonnet', isDefault: true, efforts: [] }]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: 'sess-wsl' } }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const wslHost = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: '01b402a5::/home/wcs/app',
        branch: 'wcs',
        displayName: 'wcs',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: '01b402a5::/home/wcs/app',
            kind: 'worktree',
            name: 'wcs',
            project: 'app',
            projectId: 'proj-wsl',
            path: '/home/wcs/app',
            branch: 'refs/heads/wcs',
            hostId: 'runtime:wsl%3Aubuntu'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'proj-wsl',
            name: 'app',
            kind: 'git',
            hostId: 'runtime:wsl%3Aubuntu',
            path: '/home/wcs/app'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host: wslHost })
  const catalog = await worker.request('launch.catalog', { agent: 'claude' })
  assert.equal(catalog.available, true)
  assert.equal(catalog.modelsError, null)
  assert.equal(catalog.models[0]?.id, 'claude-sonnet')

  const modelsCall = calls.find((c) => c[0] === 'agent' && c[1] === 'models')
  assert.ok(modelsCall)
  assert.equal(modelsCall[modelsCall.indexOf('--environment') + 1], 'wsl:ubuntu')
  assert.equal(modelsCall[modelsCall.indexOf('--worktree') + 1], 'path:/home/wcs/app')

  const created = await worker.request('tasks.create', {
    projectId: 'proj-wsl',
    prompt: '在 WSL 中运行检查'
  })
  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)

  const launchCall = calls.find((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.ok(launchCall)
  assert.equal(launchCall[launchCall.indexOf('--environment') + 1], 'wsl:ubuntu')
  assert.equal(launchCall[launchCall.indexOf('--worktree') + 1], 'path:/home/wcs/app')

  await worker.deactivate()
})

test('retries listAgentModels without --worktree when CLI returns selector_not_found', async () => {
  const modelCalls: string[][] = []
  setCliRunnerForTests(async (args) => {
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { agents: [{ id: 'claude', name: 'Claude', default: true }] }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'models') {
      modelCalls.push([...args])
      if (args.includes('--worktree')) {
        return {
          stdout: JSON.stringify({
            ok: false,
            error: { code: 'selector_not_found', message: 'selector_not_found' }
          }),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agent: 'claude',
            models: [{ id: 'claude-opus', label: 'Claude Opus', isDefault: true, efforts: [] }]
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = createMockHost()
  const worker = await mountWorker(main, { host })
  const catalog = await worker.request('launch.catalog', { agent: 'claude' })

  assert.equal(catalog.available, true)
  assert.equal(catalog.modelsError, null)
  assert.equal(catalog.models[0]?.id, 'claude-opus')
  assert.equal(modelCalls.length, 2)
  assert.ok(modelCalls[0]?.includes('--worktree'))
  assert.ok(!modelCalls[1]?.includes('--worktree'))

  await worker.deactivate()
})

test('probes external WSL environment when host workspace.list omits WSL workspaces', async () => {
  const calls: string[][] = []
  setCliRunnerForTests(async (args) => {
    calls.push([...args])
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'local', id: 'local', name: 'this machine' },
              { kind: 'ssh', id: 'ssh-1', name: 'vps' },
              { kind: 'environment', id: 'wsl:ubuntu', name: 'Ubuntu (WSL)' }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'worktree' && args[1] === 'show') {
      const envIdx = args.indexOf('--environment')
      assert.equal(args[envIdx + 1], 'wsl:ubuntu')
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: '01b402a5::/home/wcs/projects/work-project/cloud-his-pro',
              path: '/home/wcs/projects/work-project/cloud-his-pro',
              identity: { key: 'wt2:local:4d9e7531-91ec-4131-b045-fe50a8973a86' },
              environment: { id: 'wsl:ubuntu', name: 'Ubuntu (WSL)' },
              address: {
                environment: 'wsl:ubuntu',
                worktree: 'identity:wt2:local:4d9e7531-91ec-4131-b045-fe50a8973a86'
              }
            }
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agents: [{ id: 'antigravity', name: 'Antigravity', default: true }]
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
            agent: 'antigravity',
            models: [{ id: 'gemini-4-neon', label: 'Gemini Neon', isDefault: true, efforts: [] }]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: 'sess-wsl-probed' } }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  // Mirrors real Orca desktop behavior: workspace.list/project.list only return local rows,
  // while workspace.readContext returns the active WSL workspace without hostId.
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: '01b402a5::/home/wcs/projects/work-project/cloud-his-pro',
        branch: 'wcs',
        displayName: 'wcs',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'local-repo::D:/code/local-app',
            kind: 'worktree',
            name: 'main',
            project: 'local-app',
            projectId: 'local-repo',
            path: 'D:/code/local-app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'local-repo',
            name: 'local-app',
            kind: 'git',
            hostId: 'local',
            path: 'D:/code/local-app'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const board = await worker.request('board.get')
  assert.equal(board.context.hostId, 'runtime:wsl%3Aubuntu')
  assert.equal(board.context.projectId, '01b402a5::/home/wcs/projects/work-project/cloud-his-pro')

  const catalog = await worker.request('launch.catalog', { agent: 'antigravity' })
  assert.equal(catalog.available, true)
  assert.equal(catalog.modelsError, null)
  assert.equal(catalog.models[0]?.id, 'gemini-4-neon')

  const created = await worker.request('tasks.create', {
    projectId: board.context.projectId!,
    prompt: '检查医保状态枚举',
    launchConfig: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' }
  })
  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  assert.equal(launched.sessionId, 'sess-wsl-probed')
  assert.equal(launched.task?.status, 'doing')

  const hostListCalls = calls.filter((c) => c[0] === 'host' && c[1] === 'list')
  assert.equal(hostListCalls.length, 1)

  const modelsCall = calls.find((c) => c[0] === 'agent' && c[1] === 'models')
  assert.ok(modelsCall)
  assert.equal(modelsCall[modelsCall.indexOf('--environment') + 1], 'wsl:ubuntu')
  assert.equal(
    modelsCall[modelsCall.indexOf('--worktree') + 1],
    'identity:wt2:local:4d9e7531-91ec-4131-b045-fe50a8973a86'
  )

  const launchCall = calls.find((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.ok(launchCall)
  assert.equal(launchCall[launchCall.indexOf('--environment') + 1], 'wsl:ubuntu')
  assert.equal(
    launchCall[launchCall.indexOf('--worktree') + 1],
    'identity:wt2:local:4d9e7531-91ec-4131-b045-fe50a8973a86'
  )

  await worker.deactivate()
})

test('re-probes external environment and retries tasks.launch after selector_not_found', async () => {
  let envAvailable = false
  const launchCalls: string[][] = []

  setCliRunnerForTests(async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: envAvailable
              ? [{ kind: 'environment', id: 'wsl:ubuntu', name: 'Ubuntu (WSL)' }]
              : [{ kind: 'local', id: 'local', name: 'this machine' }]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'worktree' && args[1] === 'show') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: '01b402a5::/home/wcs/app',
              path: '/home/wcs/app',
              address: {
                environment: 'wsl:ubuntu',
                worktree: 'identity:wt2:local:retry-id'
              }
            }
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      launchCalls.push([...args])
      if (!args.includes('--environment')) {
        envAvailable = true
        return {
          stdout: JSON.stringify({
            ok: false,
            error: { code: 'selector_not_found', message: 'selector_not_found' }
          }),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: 'sess-retry-ok' } }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: '01b402a5::/home/wcs/app',
        branch: 'wcs',
        displayName: 'wcs',
        terminals: []
      },
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false }
    }
  })

  const worker = await mountWorker(main, { host })
  const created = await worker.request('tasks.create', {
    projectId: '01b402a5::/home/wcs/app',
    prompt: '触发重试',
    launchConfig: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' }
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  assert.equal(launched.sessionId, 'sess-retry-ok')
  assert.equal(launchCalls.length, 2)
  assert.ok(!launchCalls[0]?.includes('--environment'))
  assert.equal(launchCalls[1]?.[launchCalls[1].indexOf('--environment') + 1], 'wsl:ubuntu')
  assert.equal(
    launchCalls[1]?.[launchCalls[1].indexOf('--worktree') + 1],
    'identity:wt2:local:retry-id'
  )

  await worker.deactivate()
})

test('auto-archives expired done tasks on board.get and supports search, restore, and delete', async () => {
  const now = Date.now()
  const tenDaysAgo = now - 10 * 86_400_000
  const oneHourAgo = now - 3_600_000

  const host = mockHost({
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
    },
    storage: {
      'tasks:v1': {
        version: 1,
        tasks: [
          {
            id: 'old-done-1',
            projectId: 'proj-demo',
            title: '历史医保接口排查',
            prompt: '核对 settlement 状态码',
            status: 'done',
            pinned: false,
            order: 0,
            createdAt: tenDaysAgo - 1000,
            updatedAt: tenDaysAgo,
            completedAt: tenDaysAgo
          },
          {
            id: 'recent-done-1',
            projectId: 'proj-demo',
            title: '近期优化',
            prompt: '检查缓存命中率',
            status: 'done',
            pinned: false,
            order: 1,
            createdAt: oneHourAgo - 1000,
            updatedAt: oneHourAgo,
            completedAt: oneHourAgo
          },
          {
            id: 'other-proj-old-done',
            projectId: 'proj-other',
            title: '其他项目旧任务',
            prompt: '检查结算单导出',
            status: 'done',
            pinned: false,
            order: 0,
            createdAt: tenDaysAgo - 2000,
            updatedAt: tenDaysAgo,
            completedAt: tenDaysAgo
          }
        ]
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('board.get')

  // Only recent-done-1 remains active; both 10-day-old tasks are auto-archived
  assert.deepEqual(
    snapshot.tasks.map((t) => t.id),
    ['recent-done-1']
  )
  assert.equal(snapshot.archiveSummary.totalCount, 2)
  assert.equal(snapshot.archiveSummary.countByProject['proj-demo'], 1)
  assert.equal(snapshot.archiveSummary.countByProject['proj-other'], 1)

  // Search scoped to proj-demo
  const searchDemo = await worker.request('archive.search', {
    projectId: 'proj-demo',
    query: 'settlement'
  })
  assert.equal(searchDemo.items.length, 1)
  assert.equal(searchDemo.items[0]?.id, 'old-done-1')
  assert.equal(searchDemo.hasMore, false)
  assert.equal(searchDemo.totalArchived, 1)

  // Search across all projects with pagination
  const page1 = await worker.request('archive.search', {
    projectId: '__all__',
    limit: 1,
    offset: 0
  })
  assert.equal(page1.items.length, 1)
  assert.equal(page1.hasMore, true)
  assert.equal(page1.totalArchived, 2)

  // Restore old-done-1 back to active todo
  const restored = await worker.request('archive.restore', {
    id: 'old-done-1',
    targetStatus: 'todo'
  })
  assert.equal(restored.task.id, 'old-done-1')
  assert.equal(restored.task.status, 'todo')
  assert.equal(restored.archiveSummary.totalCount, 1)
  assert.equal(restored.archiveSummary.countByProject['proj-demo'], undefined)
  assert.ok(restored.tasks.some((t) => t.id === 'old-done-1' && t.status === 'todo'))

  // Delete remaining archived task and verify bucket & index clean up
  const deleted = await worker.request('archive.delete', { id: 'other-proj-old-done' })
  assert.equal(deleted.removed, true)
  assert.equal(deleted.archiveSummary.totalCount, 0)

  const afterDelete = await worker.request('archive.search', { projectId: '__all__' })
  assert.equal(afterDelete.items.length, 0)
  assert.equal(afterDelete.totalArchived, 0)

  await worker.deactivate()
})

test('auto-archives overflow done tasks when per-project active cap is exceeded and broadcasts lightweight board.changed', async () => {
  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  for (let i = 1; i <= 22; i += 1) {
    const created = await worker.request('tasks.create', {
      projectId: 'proj-demo',
      prompt: `完成任务 #${i}`
    })
    await worker.request('tasks.update', { id: created.task.id, status: 'done' })
  }

  const snapshot = await worker.request('board.get')
  assert.equal(snapshot.tasks.filter((t) => t.status === 'done').length, 20)
  assert.equal(snapshot.archiveSummary.totalCount, 2)
  assert.equal(snapshot.archiveSummary.countByProject['proj-demo'], 2)

  // Verify board.changed posts lightweight metadata (revision + archiveSummary), never full tasks
  const boardPosts = worker.posts.filter((p) => p.event === 'board.changed')
  assert.ok(boardPosts.length > 0)
  const lastPayload = boardPosts[boardPosts.length - 1]?.payload as Record<string, unknown>
  assert.equal(typeof lastPayload.revision, 'number')
  assert.equal('tasks' in lastPayload, false)

  // Verify in-memory cache avoided re-reading tasks:v1 from storage on every write
  const taskGets = host.calls.filter(
    (c) => c.method === 'storage.get' && (c.params as { key?: string })?.key === 'tasks:v1'
  )
  assert.equal(taskGets.length, 1)

  await worker.deactivate()
})

test('deduplicates concurrent launch.catalog CLI calls and skips terminal-only workspace.changed noise', async () => {
  let installedCalls = 0
  let modelsCalls = 0
  setCliRunnerForTests(async (args) => {
    await new Promise((r) => setTimeout(r, 15))
    if (args[0] === 'agent' && args[1] === 'installed') {
      installedCalls += 1
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { agents: [{ id: 'claude', name: 'Claude', default: true }] }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'models') {
      modelsCalls += 1
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agent: 'claude',
            models: [{ id: 'claude-sonnet', label: 'Claude Sonnet', isDefault: true, efforts: [] }]
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  const [c1, c2] = await Promise.all([
    worker.request('launch.catalog', { agent: 'claude' }),
    worker.request('launch.catalog', { agent: 'claude' })
  ])
  assert.equal(c1.models[0]?.id, 'claude-sonnet')
  assert.equal(c2.models[0]?.id, 'claude-sonnet')
  assert.equal(installedCalls, 1)
  assert.equal(modelsCalls, 1)

  // First workspace.changed broadcasts; second with only terminal list changed is skipped
  await worker.emit('workspace.changed', {
    context: { workspaceId: 'ws-1', branch: 'main', displayName: 'main', terminals: [] }
  })
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'ws-1',
      branch: 'main',
      displayName: 'main',
      terminals: [{ id: 'term-1', title: 'bash' }]
    }
  })

  const contextPosts = worker.posts.filter((p) => p.event === 'context.changed')
  assert.equal(contextPosts.length, 1)

  await worker.deactivate()
})

test('short-circuits external environment probes on first hit and aborts slower probes', async () => {
  let slowAborted = false
  setCliRunnerForTests(async (args, options) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'environment', id: 'wsl:slow', name: 'Slow WSL' },
              { kind: 'environment', id: 'wsl:fast', name: 'Fast WSL' }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'worktree' && args[1] === 'show') {
      const env = args[args.indexOf('--environment') + 1]
      if (env === 'wsl:slow') {
        return await new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error('timeout')), 5000)
          const onAbort = () => {
            clearTimeout(timer)
            slowAborted = true
            reject(new Error('aborted'))
          }
          if (options?.signal?.aborted) {
            onAbort()
            return
          }
          options?.signal?.addEventListener('abort', onAbort, { once: true })
        })
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: 'repo::/home/u/app',
              path: '/home/u/app',
              address: { environment: 'wsl:fast', worktree: 'identity:wt2:local:fast-hit' }
            }
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'repo::/home/u/app',
        branch: 'main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false }
    }
  })

  const worker = await mountWorker(main, { host })
  const startedAt = Date.now()
  const board = await worker.request('board.get')
  const elapsedMs = Date.now() - startedAt

  assert.equal(board.context.hostId, 'runtime:wsl%3Afast')
  assert.equal(slowAborted, true)
  assert.ok(elapsedMs < 1000, `Expected fast short-circuit, took ${elapsedMs}ms`)

  await worker.deactivate()
})

test('retries WSL chat launch via WSL local CLI when paired WebSocket refuses registered-agent chat', async () => {
  const launchAttempts: { args: string[]; wslDistro?: string }[] = []

  setCliRunnerForTests(async (args, options) => {
    if (args[0] === 'agent' && args[1] === 'launch') {
      launchAttempts.push({ args: [...args], wslDistro: options?.wslDistro })
      if (!options?.wslDistro) {
        return {
          stdout: JSON.stringify({
            ok: false,
            error: {
              code: 'agent_launch_surface_unavailable',
              message:
                "Antigravity can't open as a chat here because this client can't show this agent's chats. Start it in a terminal instead."
            }
          }),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            outcome: { kind: 'structured', sessionId: 'sess-agy-wsl-chat' }
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'runtime:wsl%3Aubuntu::wt2:local:agy-wsl-1',
        branch: 'main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'runtime:wsl%3Aubuntu::wt2:local:agy-wsl-1',
            kind: 'worktree',
            name: 'main',
            project: 'wsl-app',
            projectId: 'proj-wsl',
            path: '/home/wcs/wsl-app',
            branch: 'main',
            hostId: 'runtime:wsl%3Aubuntu'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'proj-wsl',
            name: 'wsl-app',
            kind: 'git',
            hostId: 'runtime:wsl%3Aubuntu',
            path: '/home/wcs/wsl-app'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const created = await worker.request('tasks.create', {
    projectId: 'proj-wsl',
    prompt: '在 WSL 用 Antigravity Chat 排查问题',
    launchConfig: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, true)
  assert.equal(launched.surface, 'chat')
  assert.equal(launched.sessionId, 'sess-agy-wsl-chat')
  assert.equal(launched.task?.status, 'doing')
  assert.equal(launched.task?.lastLaunch?.surface, 'chat')

  assert.equal(launchAttempts.length, 2)
  assert.equal(launchAttempts[0]?.wslDistro, undefined)
  assert.equal(
    launchAttempts[0]?.args[launchAttempts[0].args.indexOf('--environment') + 1],
    'wsl:ubuntu'
  )
  assert.equal(launchAttempts[1]?.wslDistro, 'ubuntu')
  assert.ok(!launchAttempts[1]?.args.includes('--environment'))
  assert.equal(
    launchAttempts[1]?.args[launchAttempts[1].args.indexOf('--surface') + 1],
    'chat'
  )
  assert.equal(
    launchAttempts[1]?.args[launchAttempts[1].args.indexOf('--agent') + 1],
    'antigravity'
  )

  await worker.deactivate()
})

test('signals terminal fallback confirmation when chat is unavailable and launches terminal after explicit confirmation', async () => {
  const launchAttempts: { args: string[]; wslDistro?: string }[] = []

  setCliRunnerForTests(async (args, options) => {
    if (args[0] === 'agent' && args[1] === 'launch') {
      launchAttempts.push({ args: [...args], wslDistro: options?.wslDistro })
      const surface = args[args.indexOf('--surface') + 1]
      if (surface === 'chat') {
        return {
          stdout: JSON.stringify({
            ok: false,
            error: {
              code: 'agent_launch_surface_unavailable',
              message:
                "Antigravity can't open as a chat here because this client can't show this agent's chats. Start it in a terminal instead."
            }
          }),
          stderr: ''
        }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            outcome: { kind: 'terminal', handle: 'term-42' }
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = createMockHost()
  const worker = await mountWorker(main, { host })
  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    prompt: '先尝试 Chat，失败后再由用户确认降级终端',
    launchConfig: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' }
  })

  // Step 1: chat launch fails and asks for explicit terminal fallback confirmation (task stays todo)
  const first = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(first.ok, false)
  assert.equal(first.canFallbackToTerminal, true)
  assert.equal(first.fallbackAgent, 'antigravity')
  assert.equal(launchAttempts.length, 1)

  const boardAfterRefusal = await worker.request('board.get')
  assert.equal(boardAfterRefusal.tasks.find((t) => t.id === created.task.id)?.status, 'todo')

  // Step 2: after user confirms, launch explicitly with surface='terminal'
  const second = await worker.request('tasks.launch', {
    id: created.task.id,
    surface: 'terminal'
  })
  assert.equal(second.ok, true)
  assert.equal(second.surface, 'terminal')
  assert.equal(second.task?.status, 'doing')
  assert.equal(second.task?.lastLaunch?.surface, 'terminal')
  assert.equal(launchAttempts.length, 2)
  assert.equal(
    launchAttempts[1]?.args[launchAttempts[1].args.indexOf('--surface') + 1],
    'terminal'
  )

  await worker.deactivate()
})

test('preserves terminal fallback confirmation when WSL local CLI bypass is unavailable', async () => {
  setCliRunnerForTests(async (args, options) => {
    if (args[0] === 'agent' && args[1] === 'launch') {
      if (!options?.wslDistro) {
        return {
          stdout: JSON.stringify({
            ok: false,
            error: {
              code: 'agent_launch_surface_unavailable',
              message:
                "Antigravity can't open as a chat here because this client can't show this agent's chats. Start it in a terminal instead."
            }
          }),
          stderr: ''
        }
      }
      throw Object.assign(new Error('WSL 内未找到 orca CLI'), { stderr: 'WSL 内未找到 orca CLI' })
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'runtime:wsl%3Aubuntu::wt2:local:agy-wsl-2',
        branch: 'main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'runtime:wsl%3Aubuntu::wt2:local:agy-wsl-2',
            kind: 'worktree',
            name: 'main',
            project: 'wsl-app',
            projectId: 'proj-wsl',
            path: '/home/wcs/wsl-app',
            branch: 'main',
            hostId: 'runtime:wsl%3Aubuntu'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'proj-wsl',
            name: 'wsl-app',
            kind: 'git',
            hostId: 'runtime:wsl%3Aubuntu',
            path: '/home/wcs/wsl-app'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const created = await worker.request('tasks.create', {
    projectId: 'proj-wsl',
    prompt: 'WSL 本地 CLI 缺失时保留终端降级确认',
    launchConfig: { agent: 'antigravity', model: '', effort: '' }
  })

  const launched = await worker.request('tasks.launch', { id: created.task.id })
  assert.equal(launched.ok, false)
  assert.equal(launched.canFallbackToTerminal, true)
  assert.equal(launched.fallbackAgent, 'antigravity')
  assert.match(launched.error ?? '', /can't show this agent's chats/i)

  await worker.deactivate()
})

test('does not match local Windows main-branch workspace when active WSL workspace is also on main', async () => {
  setCliRunnerForTests(async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'local', id: 'local', name: 'this machine' },
              { kind: 'environment', id: 'wsl:ubuntu', name: 'Ubuntu (WSL)' }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'worktree' && args[1] === 'show' && args.includes('wsl:ubuntu')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktree: {
              id: '116f311f::/home/wcs/projects/work-project/qf-diagno-pay',
              path: '/home/wcs/projects/work-project/qf-diagno-pay',
              identity: { key: 'wt2:local:7fcf758f-3db3-4347-a2e5-d686d8e62cd4' }
            }
          }
        }),
        stderr: ''
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  })

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: '116f311f::/home/wcs/projects/work-project/qf-diagno-pay',
        branch: 'refs/heads/main',
        displayName: 'main',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: '7880dbdd::D:/wcs-personal-assistant',
            kind: 'worktree',
            name: 'main',
            project: 'wcs-personal-assistant',
            projectId: 'github:bjorne1/wcs-personal-assistant',
            path: 'D:/wcs-personal-assistant',
            branch: 'refs/heads/main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          {
            id: 'github:bjorne1/wcs-personal-assistant',
            name: 'wcs-personal-assistant',
            kind: 'git',
            hostId: 'local',
            path: 'D:/wcs-personal-assistant'
          }
        ],
        truncated: false
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const board = await worker.request('board.get')
  assert.equal(board.context.workspacePath, '/home/wcs/projects/work-project/qf-diagno-pay')
  assert.equal(board.context.projectId, '116f311f::/home/wcs/projects/work-project/qf-diagno-pay')
  assert.equal(board.context.hostId, 'runtime:wsl%3Aubuntu')

  await worker.deactivate()
})

function assertStrictJsonValue(value: unknown, path = '$'): void {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertStrictJsonValue(item, `${path}[${index}]`))
    return
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assert.notEqual(entry, undefined, `Expected strict JSON value without undefined at ${path}.${key}`)
      assertStrictJsonValue(entry, `${path}.${key}`)
    }
    return
  }
  assert.fail(`Expected strict JSON value at ${path}, got ${typeof value}`)
}

test('returns strict JSON values without undefined properties for tasks.update and tasks.reorder', async () => {
  const host = createMockHost()
  const worker = await mountWorker(main, { host })

  const created = await worker.request('tasks.create', {
    projectId: 'proj-demo',
    title: '校验 JSON 返回值',
    prompt: '确保 RPC 返回不包含 undefined 属性'
  })
  assertStrictJsonValue(created, 'tasks.create')

  const pinned = await worker.request('tasks.update', {
    id: created.task.id,
    pinned: true
  })
  assertStrictJsonValue(pinned, 'tasks.update(pin)')
  assert.equal('archivedCount' in pinned, false)
  assert.equal('archiveSummary' in pinned, false)

  const done = await worker.request('tasks.update', {
    id: created.task.id,
    status: 'done'
  })
  assertStrictJsonValue(done, 'tasks.update(done)')
  assert.equal('archivedCount' in done, false)
  assert.ok(done.archiveSummary)

  const reordered = await worker.request('tasks.reorder', {
    id: created.task.id,
    targetStatus: 'done',
    targetIndex: 0
  })
  assertStrictJsonValue(reordered, 'tasks.reorder(done)')
  assert.equal('archivedCount' in reordered, false)
  assert.ok(reordered.archiveSummary)

  await worker.deactivate()
})
