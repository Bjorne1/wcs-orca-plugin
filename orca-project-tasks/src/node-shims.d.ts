declare module 'node:child_process' {
  export interface ExecFileOptions {
    cwd?: string
    env?: Record<string, string | undefined>
    timeout?: number
    maxBuffer?: number
    windowsHide?: boolean
    shell?: boolean
    signal?: AbortSignal
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: (Error & { code?: string | number; killed?: boolean }) | null, stdout: string, stderr: string) => void
  ): void
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
}

declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...paths: string[]): string
}

declare module 'node:crypto' {
  export function randomUUID(): string
}

declare const process: {
  readonly platform: string
  readonly execPath: string
  readonly env: Record<string, string | undefined>
}
