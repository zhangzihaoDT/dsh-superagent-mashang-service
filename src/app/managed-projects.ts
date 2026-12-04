import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export const businessRoot = (env = process.env): string =>
  env.DSH_SUPERAGENT_BUSINESS_ROOT?.trim() || join(homedir(), 'Documents/github/mashang-service')

export const CPCA_JOB = 'cpca-weekly-briefing'
export const CPCA_POSTER = 'cpca-market-retail-poster'
export const CPCA_EXPORT = 'exports/cpca/briefing.v1.json'
export const CPCA_VALIDATE = 'scripts/validate_cpca_briefing.py'
export const CPCA_STANDARD = 'CPCA/data/standard_dataset.csv'
export const KNBASE_RESOLVE = 'mashang-knbase.resolve_url'
export const CPCA_REFRESH = 'mashang-data.cpca.refresh'
export const CPCA_INGEST = 'mashang-data.cpca.ingest'
export const CPCA_JOB_SPEC = {
  id: CPCA_JOB, label: '全国乘用车市场零售简报',
  grants: { 'mashang-knbase': [KNBASE_RESOLVE], 'mashang-data': [CPCA_REFRESH, CPCA_INGEST, 'validate'],
    'mashang-service': [CPCA_POSTER] },
} as const

/** Host-side capabilities are separate from Source subscriptions and Ticket workspace grants. */
export function managedProjects(env = process.env, serviceRoot = businessRoot(env)) {
  return {
    'mashang-knbase': {
      id: 'mashang-knbase', repository: env.DSH_SUPERAGENT_KNBASE_REPOSITORY?.trim() || 'zhangzihaoDT/myknbase',
      root: env.DSH_SUPERAGENT_KNBASE_ROOT?.trim() || join(dirname(serviceRoot), 'mashang-knbase'),
      runtime: env.DSH_SUPERAGENT_KNBASE_NODE?.trim() || 'node',
      capabilities: { [KNBASE_RESOLVE]: 'server/fetch-engine/cli.js' },
      jobs: [CPCA_JOB],
    },
    'mashang-data': {
      id: 'mashang-data', repository: env.DSH_SUPERAGENT_DATA_REPOSITORY?.trim() || 'zhangzihaoDT/mashang-data',
      root: env.DSH_SUPERAGENT_DATA_ROOT?.trim() || join(dirname(serviceRoot), 'mashang-data'),
      runtime: env.DSH_SUPERAGENT_DATA_PYTHON?.trim() || 'python3',
      capabilities: { [CPCA_REFRESH]: 'scripts/cpca_refresh.py', [CPCA_INGEST]: 'scripts/cpca_ingest.py', validate: CPCA_VALIDATE },
      jobs: [CPCA_JOB],
    },
    'mashang-service': {
      id: 'mashang-service', repository: 'zhangzihaoDT/mashang-service',
      root: serviceRoot, runtime: '.venv/bin/python',
      capabilities: { poster: CPCA_POSTER },
      jobs: [CPCA_JOB],
    },
  } as const
}

export type ManagedProjects = ReturnType<typeof managedProjects>
export type ManagedProject = ManagedProjects[keyof ManagedProjects]

/** Allow only project-local execution, with no inherited agent, Git, Make, or image credentials. */
export function projectEnvironment(env = process.env): NodeJS.ProcessEnv {
  const { PATH, HOME, TMPDIR, SYSTEMROOT, LANG, LC_ALL } = env
  return { PATH, HOME, TMPDIR, SYSTEMROOT, LANG, LC_ALL, PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
}

export async function verifyProject(project: ManagedProject, signal: AbortSignal): Promise<string> {
  if (!isAbsolute(project.root)) throw new Error(`${project.id} 生产根目录必须为绝对路径`)
  const root = await realpath(project.root)
  if (!(await lstat(join(root, '.git'))).isDirectory()) throw new Error(`${project.id} 必须是主 Git checkout`)
  const git = async (...args: string[]) => (await exec('git', args, {
    cwd: root, env: projectEnvironment(), signal, timeout: 10_000,
  })).stdout.trim()
  if (await realpath(await git('rev-parse', '--show-toplevel')) !== root) throw new Error(`${project.id} Git 根目录不一致`)
  if (project.repository) {
    const origin = await git('remote', 'get-url', 'origin').catch(() => '')
    const slug = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(origin)?.[1]
    if (slug?.toLowerCase() !== project.repository.toLowerCase()) throw new Error(`${project.id} GitHub origin 与配置不一致`)
  }
  return root
}

/** A fixed entry must resolve to a regular file in the verified checkout. */
export async function verifyCapability(root: string, entry: string): Promise<string> {
  const path = join(root, entry)
  if (!path.startsWith(root + '/') || await realpath(path) !== path || !(await lstat(path)).isFile()) {
    throw new Error('受管入口不在已验证的项目中')
  }
  return path
}
