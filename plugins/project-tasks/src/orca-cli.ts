import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EffortOption, InstalledAgent, ModelOption } from './types'

export interface CliExecResult {
  stdout: string
  stderr: string
}

export type LaunchSurface = 'chat' | 'terminal'

export interface CliRunOptions {
  timeoutMs?: number
  signal?: AbortSignal
  wslDistro?: string
}

export type CliRunner = (
  args: readonly string[],
  options?: CliRunOptions
) => Promise<CliExecResult>

export interface LaunchChatInput {
  agent: string
  prompt: string
  worktreeSelector?: string
  environment?: string
  model?: string
  effort?: string
  surface?: LaunchSurface
  viaWslLocalCli?: boolean
  focus?: boolean
}

export interface LaunchChatResult {
  ok: boolean
  surface: string | null
  sessionId: string | null
  error?: string
  errorCode?: string | null
}

const WSL_ORCA_WRAPPER =
  'if [ -x "$HOME/.orca/cli/bin/orca" ]; then exec "$HOME/.orca/cli/bin/orca" "$@"; ' +
  'elif command -v orca >/dev/null 2>&1; then exec orca "$@"; ' +
  'else echo "WSL 内未找到 orca CLI (~/.orca/cli/bin/orca)" >&2; exit 127; fi'

export function wslDistroFromEnvironment(environment: string | null | undefined): string | null {
  const trimmed = environment?.trim()
  if (!trimmed) return null
  if (!/^wsl:/i.test(trimmed)) return null
  const distro = trimmed.slice(4).trim()
  return distro || null
}

export function isClientCannotRenderChatError(
  result: Pick<LaunchChatResult, 'error' | 'errorCode'>
): boolean {
  const msg = result.error ?? ''
  return /can't show this agent'?s chats|client_cannot_render_chat/i.test(msg)
}

export function isChatSurfaceUnavailableError(
  result: Pick<LaunchChatResult, 'error' | 'errorCode'>
): boolean {
  if (result.errorCode === 'agent_launch_surface_unavailable') {
    return true
  }
  const msg = result.error ?? ''
  return /can't open as a chat|start it in a terminal instead|agent_launch_surface_unavailable|--surface terminal/i.test(
    msg
  )
}

let cachedCandidateBinaries: string[] | null = null
let resolvedBinary: string | null = null

export function resetCliBinaryCacheForTests(): void {
  cachedCandidateBinaries = null
  resolvedBinary = null
}

function candidateBinaries(): string[] {
  if (cachedCandidateBinaries) {
    return cachedCandidateBinaries
  }
  const candidates: string[] = []
  const addIfExists = (p: string) => {
    if (p && existsSync(p) && !candidates.includes(p)) {
      candidates.push(p)
    }
  }

  // Prefer the real Orca CLI binary before bare `orca`: on Windows, a plugin worker's cwd is
  // Orca's install directory (which contains the Electron GUI `orca.exe`), so CreateProcessW
  // would otherwise resolve bare `orca` to Electron instead of `resources/bin/orca.exe`.
  const execDir = process.execPath ? dirname(process.execPath) : ''
  if (process.platform === 'win32') {
    if (execDir) {
      addIfExists(join(execDir, 'resources', 'bin', 'orca.exe'))
      addIfExists(join(execDir, '..', 'resources', 'bin', 'orca.exe'))
    }
    const localAppData = process.env.LOCALAPPDATA
    if (localAppData) {
      addIfExists(join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    }
    // Search PATH entries explicitly for a `resources/bin/orca.exe` or `orca.exe` outside Electron dir.
    const pathEntries = (process.env.PATH || process.env.Path || '').split(';').filter(Boolean)
    for (const dir of pathEntries) {
      addIfExists(join(dir, 'orca.exe'))
    }
  } else if (process.platform === 'darwin') {
    if (execDir) {
      addIfExists(join(execDir, '..', 'Resources', 'bin', 'orca'))
    }
    addIfExists('/Applications/Orca.app/Contents/Resources/bin/orca')
  }

  candidates.push('orca')
  cachedCandidateBinaries = candidates
  return candidates
}

function cleanCliEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

function execBinary(
  bin: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<CliExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        env: cleanCliEnv(),
        timeout: options.timeoutMs ?? 25000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        shell: false,
        signal: options.signal
      },
      (error, stdout, stderr) => {
        if (error) {
          const enriched = Object.assign(new Error(error.message || stderr || 'orca CLI failed'), {
            code: error.code,
            stdout,
            stderr
          })
          reject(enriched)
          return
        }
        resolve({ stdout, stderr })
      }
    )
  })
}

export const defaultCliRunner: CliRunner = async (args, options) => {
  const wslDistro = options?.wslDistro?.trim()
  if (wslDistro) {
    return await execBinary(
      'wsl.exe',
      ['-d', wslDistro, '--exec', 'sh', '-c', WSL_ORCA_WRAPPER, 'orca-wsl-cli', ...args],
      { timeoutMs: options?.timeoutMs, signal: options?.signal }
    )
  }

  if (resolvedBinary) {
    try {
      return await execBinary(resolvedBinary, args, options)
    } catch (err) {
      const code = (err as { code?: string | number })?.code
      if (code !== 'ENOENT') throw err
      resolvedBinary = null
      cachedCandidateBinaries = null
    }
  }

  const bins = candidateBinaries()
  let lastError: unknown
  for (const bin of bins) {
    try {
      const result = await execBinary(bin, args, options)
      resolvedBinary = bin
      return result
    } catch (err) {
      lastError = err
      const code = (err as { code?: string | number })?.code
      if (code === 'ENOENT') continue
      throw err
    }
  }
  throw lastError ?? new Error('未找到 orca CLI 可执行文件')
}

function parseJsonEnvelope(stdout: string, stderr?: string): Record<string, unknown> {
  const trimmed = stdout.trim()
  if (!trimmed) {
    throw new Error(stderr?.trim() || 'orca CLI 返回为空')
  }
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    // Some commands may emit notice lines before JSON; locate the last top-level JSON object.
    const start = trimmed.indexOf('{')
    if (start >= 0) {
      try {
        return JSON.parse(trimmed.slice(start)) as Record<string, unknown>
      } catch {
        // fall through
      }
    }
    throw new Error(stderr?.trim() || trimmed.slice(0, 240))
  }
}

function extractErrorDetail(err: unknown): { message: string; code: string | null } {
  if (err && typeof err === 'object') {
    const obj = err as { stdout?: string; stderr?: string; message?: string }
    if (typeof obj.stdout === 'string' && obj.stdout.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(obj.stdout) as {
          error?: { code?: string; message?: string } | string
        }
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          return { message: parsed.error.trim(), code: null }
        }
        if (parsed.error && typeof parsed.error === 'object') {
          const code =
            typeof parsed.error.code === 'string' && parsed.error.code.trim()
              ? parsed.error.code.trim()
              : null
          if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
            return { message: parsed.error.message.trim(), code }
          }
          if (code) {
            return { message: code, code }
          }
        }
      } catch {
        // ignore
      }
    }
    if (typeof obj.stderr === 'string' && obj.stderr.trim()) {
      return { message: obj.stderr.trim(), code: null }
    }
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return { message: obj.message.trim(), code: null }
    }
  }
  return { message: String(err), code: null }
}

function extractErrorMessage(err: unknown): string {
  return extractErrorDetail(err).message
}

export async function listInstalledAgents(
  runner: CliRunner = defaultCliRunner,
  signal?: AbortSignal,
  options: { environment?: string } = {}
): Promise<InstalledAgent[]> {
  const args = ['agent', 'installed']
  if (options.environment) {
    args.push('--environment', options.environment)
  }
  args.push('--json')
  let stdout: string
  let stderr: string
  try {
    ;({ stdout, stderr } = await runner(args, { timeoutMs: 10000, signal }))
  } catch (err) {
    throw new Error(extractErrorMessage(err))
  }
  const data = parseJsonEnvelope(stdout, stderr)
  if (data.ok === false) {
    const errObj = data.error as { message?: string } | string | undefined
    throw new Error(typeof errObj === 'string' ? errObj : errObj?.message || '获取已安装 Agent 失败')
  }
  const result = (data.result ?? data) as { agents?: unknown[] }
  const rows = Array.isArray(result.agents) ? result.agents : []
  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r) => ({
      id: typeof r.id === 'string' ? r.id : '',
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : String(r.id ?? ''),
      isDefault: Boolean(r.default)
    }))
    .filter((a) => a.id.length > 0)
}

export async function listAgentModels(
  agent: string,
  options: { worktreeSelector?: string; environment?: string; runner?: CliRunner; signal?: AbortSignal } = {}
): Promise<ModelOption[]> {
  const runner = options.runner ?? defaultCliRunner
  const args = ['agent', 'models', '--agent', agent]
  if (options.environment) {
    args.push('--environment', options.environment)
  }
  if (options.worktreeSelector) {
    args.push('--worktree', options.worktreeSelector)
  }
  args.push('--json')

  let stdout: string
  let stderr: string
  try {
    ;({ stdout, stderr } = await runner(args, { timeoutMs: 25000, signal: options.signal }))
  } catch (err) {
    throw new Error(extractErrorMessage(err))
  }
  const data = parseJsonEnvelope(stdout, stderr)
  if (data.ok === false) {
    const errObj = data.error as { message?: string } | string | undefined
    throw new Error(typeof errObj === 'string' ? errObj : errObj?.message || '获取模型列表失败')
  }
  const result = (data.result ?? data) as { models?: unknown[] }
  const rows = Array.isArray(result.models) ? result.models : []
  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r) => {
      const effortsRaw = Array.isArray(r.efforts) ? r.efforts : []
      const efforts: EffortOption[] = effortsRaw
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          value: typeof e.value === 'string' ? e.value : '',
          label: typeof e.label === 'string' && e.label.trim() ? e.label.trim() : String(e.value ?? '')
        }))
        .filter((e) => e.value.length > 0)

      return {
        id: typeof r.id === 'string' ? r.id : '',
        label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : String(r.id ?? ''),
        isDefault: Boolean(r.isDefault),
        efforts,
        defaultEffort: typeof r.defaultEffort === 'string' ? r.defaultEffort : null
      }
    })
    .filter((m) => m.id.length > 0)
}

export interface ActiveWorktreeInfo {
  id: string
  identityKey: string | null
  path: string | null
  projectId: string | null
  displayName: string | null
  branch: string | null
}

export interface ResolvedWorktreeAddress {
  environment: string
  worktreeSelector: string
}

export async function listEnvironments(
  options: { runner?: CliRunner; signal?: AbortSignal } = {}
): Promise<string[]> {
  const runner = options.runner ?? defaultCliRunner
  try {
    const { stdout, stderr } = await runner(['host', 'list', '--include-wsl', '--json'], {
      timeoutMs: 8000,
      signal: options.signal
    })
    const data = parseJsonEnvelope(stdout, stderr)
    if (data.ok === false) return []
    const result = (data.result ?? data) as { hosts?: unknown[] }
    const rows = Array.isArray(result.hosts) ? result.hosts : []
    const seen = new Set<string>()
    const envs: string[] = []
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const host = row as Record<string, unknown>
      if (host.kind !== 'environment') continue
      const id = typeof host.id === 'string' ? host.id.trim() : ''
      if (!id || id === 'local' || seen.has(id)) continue
      seen.add(id)
      envs.push(id)
    }
    return envs
  } catch {
    return []
  }
}

export async function showWorktreeInEnvironment(
  environment: string,
  worktreeSelector: string,
  options: { runner?: CliRunner; signal?: AbortSignal } = {}
): Promise<ResolvedWorktreeAddress | null> {
  const runner = options.runner ?? defaultCliRunner
  try {
    const { stdout, stderr } = await runner(
      ['worktree', 'show', '--environment', environment, '--worktree', worktreeSelector, '--json'],
      { timeoutMs: 8000, signal: options.signal }
    )
    const data = parseJsonEnvelope(stdout, stderr)
    if (data.ok === false) return null
    const result = (data.result ?? data) as Record<string, unknown>
    const wt =
      result.worktree && typeof result.worktree === 'object'
        ? (result.worktree as Record<string, unknown>)
        : null
    if (!wt) return null
    const address =
      wt.address && typeof wt.address === 'object'
        ? (wt.address as Record<string, unknown>)
        : null
    const envObj =
      wt.environment && typeof wt.environment === 'object'
        ? (wt.environment as Record<string, unknown>)
        : null
    const identity =
      wt.identity && typeof wt.identity === 'object'
        ? (wt.identity as Record<string, unknown>)
        : null

    const resolvedEnv =
      (typeof address?.environment === 'string' && address.environment.trim()) ||
      (typeof envObj?.id === 'string' && envObj.id.trim()) ||
      environment
    const addressSelector =
      typeof address?.worktree === 'string' && address.worktree.trim()
        ? address.worktree.trim()
        : null
    const identityKey =
      typeof identity?.key === 'string' && identity.key.trim() ? identity.key.trim() : null
    const wtPath = typeof wt.path === 'string' && wt.path.trim() ? wt.path.trim() : null
    const wtId = typeof wt.id === 'string' && wt.id.trim() ? wt.id.trim() : null

    const resolvedSelector =
      addressSelector ||
      (identityKey
        ? identityKey.startsWith('identity:')
          ? identityKey
          : `identity:${identityKey}`
        : null) ||
      (wtPath ? `path:${wtPath}` : null) ||
      (wtId ? (wtId.includes('::') ? `id:${wtId}` : wtId) : null) ||
      worktreeSelector

    return {
      environment: resolvedEnv,
      worktreeSelector: resolvedSelector
    }
  } catch {
    return null
  }
}

export async function getActiveWorktree(
  options: { runner?: CliRunner; signal?: AbortSignal } = {}
): Promise<ActiveWorktreeInfo | null> {
  const runner = options.runner ?? defaultCliRunner
  try {
    const { stdout, stderr } = await runner(
      ['worktree', 'show', '--worktree', 'active', '--json'],
      { timeoutMs: 8000, signal: options.signal }
    )
    const data = parseJsonEnvelope(stdout, stderr)
    if (data.ok === false) return null
    const result = (data.result ?? data) as Record<string, unknown>
    const wt =
      result.worktree && typeof result.worktree === 'object'
        ? (result.worktree as Record<string, unknown>)
        : null
    if (!wt) return null
    const identity =
      wt.identity && typeof wt.identity === 'object'
        ? (wt.identity as Record<string, unknown>)
        : null
    const id = typeof wt.id === 'string' ? wt.id.trim() : ''
    const identityKey = typeof identity?.key === 'string' && identity.key.trim() ? identity.key.trim() : null
    const path = typeof wt.path === 'string' && wt.path.trim() ? wt.path.trim() : null
    if (!id && !identityKey && !path) return null
    return {
      id,
      identityKey,
      path,
      projectId: typeof wt.projectId === 'string' && wt.projectId.trim() ? wt.projectId.trim() : null,
      displayName: typeof wt.displayName === 'string' && wt.displayName.trim() ? wt.displayName.trim() : null,
      branch: typeof wt.branch === 'string' && wt.branch.trim() ? wt.branch.trim() : null
    }
  } catch {
    return null
  }
}

export async function launchAgentChat(
  input: LaunchChatInput,
  options: { runner?: CliRunner; signal?: AbortSignal } = {}
): Promise<LaunchChatResult> {
  const runner = options.runner ?? defaultCliRunner
  const requestedSurface: LaunchSurface = input.surface ?? 'chat'
  const wslDistro = input.viaWslLocalCli ? wslDistroFromEnvironment(input.environment) : null
  const args = ['agent', 'launch', '--agent', input.agent, '--surface', requestedSurface]
  if (input.environment && !wslDistro) {
    args.push('--environment', input.environment)
  }
  if (input.worktreeSelector) {
    args.push('--worktree', input.worktreeSelector)
  }
  if (input.model) {
    args.push('--model', input.model)
    if (input.effort) {
      args.push('--effort', input.effort)
    }
  }
  args.push('--prompt', input.prompt)
  if (input.focus !== false) {
    args.push('--focus')
  }
  args.push('--json')

  try {
    const { stdout, stderr } = await runner(args, {
      timeoutMs: 45000,
      signal: options.signal,
      ...(wslDistro ? { wslDistro } : {})
    })
    const data = parseJsonEnvelope(stdout, stderr)
    if (data.ok === false) {
      const errObj = data.error as { code?: string; message?: string } | string | undefined
      const errorCode =
        errObj && typeof errObj === 'object' && typeof errObj.code === 'string' && errObj.code.trim()
          ? errObj.code.trim()
          : null
      return {
        ok: false,
        surface: null,
        sessionId: null,
        error: typeof errObj === 'string' ? errObj : errObj?.message || '启动 Agent 失败',
        errorCode
      }
    }
    const result = (data.result ?? data) as Record<string, unknown>
    const outcome =
      result.outcome && typeof result.outcome === 'object'
        ? (result.outcome as Record<string, unknown>)
        : null
    const rawSurface =
      (typeof outcome?.kind === 'string' && outcome.kind) ||
      (typeof result.surface === 'string' && result.surface) ||
      requestedSurface
    const surface = rawSurface === 'structured' ? 'chat' : rawSurface
    const sessionId =
      (typeof outcome?.sessionId === 'string' && outcome.sessionId) ||
      (typeof result.sessionId === 'string' && result.sessionId) ||
      (typeof result.orcaSessionId === 'string' && result.orcaSessionId) ||
      null
    return {
      ok: true,
      surface,
      sessionId
    }
  } catch (err) {
    const detail = extractErrorDetail(err)
    return {
      ok: false,
      surface: null,
      sessionId: null,
      error: detail.message,
      errorCode: detail.code
    }
  }
}
