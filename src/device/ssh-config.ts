/** 只列出 OpenSSH 配置中的具体别名。读取列表时不运行 SSH 或 Match exec。 */
import { glob, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const MAX_CONFIG_BYTES = 256 * 1024
const MAX_CONFIG_FILES = 128

export function isSshAlias(value: string): boolean {
  return /^[a-z0-9_][a-z0-9_.-]{0,159}$/i.test(value)
}

export async function readSshAliases(config = join(homedir(), '.ssh', 'config')): Promise<string[]> {
  const sshDirectory = resolve(config, '..')
  const aliases = new Set<string>()
  const visited = new Set<string>()

  async function read(file: string): Promise<void> {
    let canonical: string
    try {
      canonical = await realpath(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (visited.has(canonical) || visited.size >= MAX_CONFIG_FILES) return
    visited.add(canonical)
    const info = await stat(canonical)
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) return

    let canInclude = true
    for (const line of (await readFile(canonical, 'utf8')).split(/\r?\n/)) {
      const directive = /^\s*([a-z]+)(?:\s*=\s*|\s+)(.*)$/i.exec(line)
      if (!directive) continue
      const [, keyword, value] = directive
      const words = [...value.matchAll(/"([^"]*)"|([^\s"#]+)|(#.*)/g)]
      const comment = words.findIndex(word => word[3] !== undefined)
      const args = words.slice(0, comment === -1 ? undefined : comment).map(word => word[1] ?? word[2])
      switch (keyword.toLowerCase()) {
        case 'host':
          canInclude = args.length === 1 && args[0] === '*'
          for (const alias of args) if (isSshAlias(alias)) aliases.add(alias)
          break
        case 'match':
          canInclude = false
          break
        case 'include':
          if (!canInclude) break
          for (const include of args) {
            const pattern = include.startsWith('~/')
              ? join(homedir(), include.slice(2))
              : resolve(sshDirectory, include)
            const matched: string[] = []
            for await (const path of glob(pattern)) {
              if (matched.length >= MAX_CONFIG_FILES) break
              matched.push(path)
            }
            for (const path of matched.sort()) await read(path)
          }
          break
      }
    }
  }

  await read(config)
  return [...aliases].sort((a, b) => a.localeCompare(b))
}
