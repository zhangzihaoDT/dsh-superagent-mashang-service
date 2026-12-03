/** Read-only projection of the loaded plugin and the route's in-process query bindings. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { querySchemas, type ServiceQueryId } from './service-query-params.ts'

export interface PluginRuntimeIdentity {
  version: string
  entry: string | null
  evaluatedAt: string
}

// Keep both diagnostic targets visible even if the dispatcher's registry loses an entry.
const targets: readonly ServiceQueryId[] = ['order-config-mix', 'launch-lock-summary']

export function queryCapabilities(registry: readonly string[], schemas: Partial<Record<ServiceQueryId, z.ZodType>>, handlerBound: boolean) {
  return targets.map(job => {
    const registered = registry.includes(job)
    const schema = registered ? schemas[job] : undefined
    const input = schema ? z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) : null
    return {
      job, registered,
      schema: input ? {
        format: 'zod-json-schema-input',
        sha256: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
        matchesDispatcherContract: schema === querySchemas[job],
      } : null,
      handler: registered && handlerBound ? { effect: 'businessJob', target: 'ServiceQueries.run' } : null,
      unavailable_reason: {
        schema: input ? null : registered ? 'schema_unavailable' : 'job_not_registered',
        handler: !registered ? 'job_not_registered' : handlerBound ? null : 'handler_not_bound',
      },
    }
  })
}

export function runtimeCapabilities(identity: PluginRuntimeIdentity | undefined, jobs: ReturnType<typeof queryCapabilities>) {
  // Use the explicit flag in the LaunchAgent invocation. Other profile-selection mechanisms require host evidence.
  const args = process.argv.slice(2)
  const profileFlags = args.flatMap((arg, index) => arg === '--profile' ? [args[index + 1]] :
    arg.startsWith('--profile=') ? [arg.slice('--profile='.length)] : [])
  const profile = profileFlags.length === 1 && /^[a-zA-Z0-9_-]{1,80}$/.test(profileFlags[0] ?? '') ? profileFlags[0]! : null
  return {
    pid: process.pid,
    profile,
    plugin: {
      version: identity?.version ?? null,
      entry: identity?.entry ?? null,
      evaluatedAt: identity?.evaluatedAt ?? null,
      loadSha256: null,
    },
    jobs,
    unavailable_reason: {
      profile: profile ? null : 'explicit_profile_argument_unavailable',
      version: identity ? null : 'plugin_entry_metadata_unavailable',
      entry: identity?.entry ? null : 'plugin_entry_path_unavailable',
      evaluatedAt: identity ? null : 'plugin_entry_metadata_unavailable',
      loadSha256: 'host_does_not_attest_loaded_module_bytes',
    },
  }
}
export type RuntimeCapabilities = ReturnType<typeof runtimeCapabilities>
