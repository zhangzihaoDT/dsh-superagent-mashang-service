import { automotiveCommand, automotiveIds, automotiveIntent, automotiveSchemas, isAutomotive, type AutomotiveCommand } from './automotive-query-params.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export const SERVICE_QUERY_IDS = ['order-config-mix', 'launch-lock-summary', ...automotiveIds] as const
export type ServiceQueryId = typeof SERVICE_QUERY_IDS[number]
const date = z.iso.date().refine(value => !value.startsWith('0000-'))
const key = z.string().regex(/^[a-z][a-z0-9]*$/i).max(40)
const orderTypes = ['集团员工', '经销商员工', '员工', '用户车', '享道', '试驾车', '大客户', '仅批售', '项目', '展车', '海外'] as const
const builtinDimensions = ['power_type', 'product_version', 'order_type'] as const

// Service Readiness V1. Service validates canonical selection and exact EAV names/codes on the bound snapshot.
const mix = z.strictObject({
  generation: key.optional(),
  family: key.optional(),
  dimension: z.string().trim().min(1).max(200),
  metric: z.enum(['locked_orders', 'retained_locked_orders', 'delivered_orders', 'invoiced_orders']).optional(),
  time_window: z.enum(['since_launch', 'since_launch_open', 'range', 'all', 'last_7_days', 'last_30_days', 'mtd', 'ytd']).optional(),
  start_date: date.optional(),
  end_date: date.optional(),
  order_type: z.enum(orderTypes).optional(),
  test_drives: z.enum(['include', 'exclude']).optional(),
  internal_test_orders: z.enum(['include', 'exclude']).optional(),
  group_by: z.literal('power_type').optional(),
  power_type: z.enum(['增程', '纯电']).optional(),
}).refine(p => !!p.generation !== !!p.family)
  .refine(p => p.time_window === 'range' ? !!p.start_date && !!p.end_date && p.start_date <= p.end_date : !p.start_date)
  .refine(p => !p.end_date || !p.time_window || ['range', 'since_launch', 'since_launch_open'].includes(p.time_window))
  .refine(p => p.time_window !== 'since_launch_open' || (p.internal_test_orders !== 'include' &&
    (p.metric === undefined || p.metric === 'locked_orders' || p.metric === 'retained_locked_orders')))
  .refine(p => p.order_type !== '试驾车' || p.test_drives !== 'exclude')
  .refine(p => p.dimension === 'seat_count' || !(p.group_by || p.power_type))

const launch = z.strictObject({
  generation: key,
  as_of: date.optional(),
  retention_basis: z.enum(['snapshot_refund_status', 'refund_approval_as_of']).optional(),
})

export type OrderQueryCommand = { job: 'order-config-mix'; params: z.infer<typeof mix> } |
  { job: 'launch-lock-summary'; params: z.infer<typeof launch> }

export type QueryCommand = OrderQueryCommand | AutomotiveCommand

export const querySchemas = { ...automotiveSchemas, 'order-config-mix': mix, 'launch-lock-summary': launch }

export function queryCommand(job: ServiceQueryId, input: unknown): QueryCommand | undefined {
  if (isAutomotive(job)) return automotiveCommand(job, input)
  if (job === 'order-config-mix') {
    const result = querySchemas[job].safeParse(input)
    if (result.success) return { job, params: result.data }
  } else {
    const result = querySchemas[job].safeParse(input)
    if (result.success) return { job, params: result.data }
  }
}

export function queryRequirements(command: OrderQueryCommand) {
  const mix = command.job === 'order-config-mix' ? command.params : undefined
  return {
    datasets: ['order_data', ...(mix && !builtinDimensions.some(dimension => dimension === mix.dimension) ? ['config_attribute'] : [])],
    definitions: ['business_definition', ...(mix ? ['metrics', 'config_semantics'] : [])],
  }
}

/** Command JSON is flat. Reject duplicate keys before JSON.parse can discard one. */
export function explicitQuery(job: ServiceQueryId, raw: string): QueryCommand | undefined {
  try {
    const input: unknown = JSON.parse(raw)
    const fields = [...raw.matchAll(/("(?:[^"\\]|\\.)*")\s*:/gs)].map(match => JSON.parse(match[1]!) as string)
    if (!input || typeof input !== 'object' || Object.keys(input).length !== fields.length || new Set(fields).size !== fields.length) return
    return queryCommand(job, input)
  } catch { return undefined }
}

type Definitions = {
  series_group_logic: Record<string, unknown>
  model_series_mapping: Record<string, string[]>
  generation_terminology_mapping?: Record<string, string[]>
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const familyAliases = { 小f: 'LS8', 小f车: 'LS8', 大f: 'LS9', 大f车: 'LS9' } as const

function identifyVehicle(text: string, rules: Definitions): [{ generation: string } | { family: string }, string] | undefined {
  const generations = Object.keys(rules.series_group_logic).filter(id => id !== '其他')
  const families = Object.keys(rules.model_series_mapping)
  const mentions = new Map<string, { generation?: string; family?: string }>()
  const ambiguous = new Set<string>()
  for (const generation of generations) {
    for (const name of [generation, ...(rules.generation_terminology_mapping?.[generation] ?? [])]) {
      const alias = compact(name)
      if (mentions.has(alias) && mentions.get(alias)?.generation !== generation) ambiguous.add(alias)
      mentions.set(alias, { generation })
    }
  }
  for (const family of families) {
    const name = compact(family)
    if (!mentions.has(name)) mentions.set(name, { family })
    for (const suffix of ['全系', '家族', '车系']) mentions.set(name + suffix, { family })
  }
  for (const [alias, family] of Object.entries(familyAliases)) if (families.includes(family)) mentions.set(alias, { family })
  for (const alias of ambiguous) mentions.set(alias, {})
  const pattern = new RegExp(`(?:智己)?(${[...mentions.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')})(?![a-z0-9])`, 'g')
  const matches = [...text.matchAll(pattern)]
  if (matches.length !== 1) return
  const match = matches[0]!
  const vehicle = mentions.get(match[1]!)
  if (vehicle?.generation) return [{ generation: vehicle.generation }, text.replace(match[0], '')]
  if (vehicle?.family) return [{ family: vehicle.family }, text.replace(match[0], '')]
}

export function naturalQuery(job: ServiceQueryId, input: string, root: string): QueryCommand | undefined {
  if (isAutomotive(job)) {
    const parsed = automotiveIntent(input)
    return parsed?.job === job ? parsed : undefined
  }
  // Consume every clause. Unhandled constraints, charts, comparisons and explanations keep their Native path.
  let text = compact(input)
  if (text.length > 420 || /https?:|\b\/job\b/.test(text)) return
  const take = (pattern: RegExp) => {
    const match = pattern.exec(text)
    if (match) text = text.replace(match[0], '')
    return match
  }
  const readOnly = /(?:请)?(?:帮我|帮忙)?(?:查询|查(?:一下)?|查看|看(?:一)?下|统计|给出|给我|请问)/
  if (!take(new RegExp(`^${readOnly.source}`))) return
  text = text
    .replace(/(?:不要|无需|不用|不)(?:刷新|更新)(?:生产)?(?:订单)?数据[，,。.]?/g, '')
    .replace(/^(?:当前|现在)/, '')
  let rules: Definitions
  try { rules = JSON.parse(readFileSync(join(root, 'shared/schema/business_definition.json'), 'utf8')) as Definitions } catch { return }
  const selected = identifyVehicle(text, rules)
  if (!selected) return
  const [vehicle, rest] = selected
  text = rest
  const sinceOpen = take(/(?:自|从)?上市(?:实际)?开放(?:锁单)?(?:以来|至今|迄今)/)
  const sinceLaunch = take(/(?:自|从)?上市(?:以来|至今|迄今(?:为止)?|后累计)/)
  const range = take(/(?:从)?(\d{4}-\d{2}-\d{2})(?:至|到|~)(\d{4}-\d{2}-\d{2})/)
  const until = take(/(?:数据)?(?:截至|截止(?:到)?|统计到)(\d{4}-\d{2}-\d{2})/)
  const pit = take(/(?:按|重建)?(?:历史时点|当时|截至该日|截止当日|当日退款审批)(?:的)?(?:留存锁单|留存)/)
  const retained = take(/(?:退款后(?:的)?留存锁单|留存锁单|未退款锁单)/)
  const normal = take(/(?:普通|累计|总)?锁单(?:订单|数量|数|量)?/)
  const clean = (filler: RegExp) => text.replace(filler, '').replace(/[\s,，。.!！?？、()（）:：]/g, '') === ''
  if (job === 'launch-lock-summary') {
    if (!('generation' in vehicle) || !sinceLaunch || sinceOpen || range || !(normal || retained || pit) || (pit && !until)) return
    if (!clean(/(?:并)?分别给出|(?:全部|全量|总)订单(?:口径的)?(?:累计)?锁单(?:数量|数|量)?|全部订单|总锁单(?:数量|数|量)?|(?:区分出|其中|并列|另列|单列)?用户车(?:口径的)?(?:锁单数(?:量)?|有多少|占比|分母|数量)?|(?:上市日期|实际开放时间|数据截止|截止时间)|和|与|及|的|以及|分别|并/g)) return
    return queryCommand(job, { ...vehicle, as_of: until?.[1], retention_basis: pit ? 'refund_approval_as_of' : undefined })
  }
  if (pit || (retained && normal)) return
  const delivered = take(/交付(?:量|数|订单)?/)
  const invoiced = take(/开票(?:量|数|订单)?/)
  if ([normal, retained, delivered, invoiced].filter(Boolean).length > 1) return
  const metric = retained ? 'retained_locked_orders' : delivered ? 'delivered_orders' : invoiced ? 'invoiced_orders' : 'locked_orders'
  const shortWindow = take(/(?:最近|近|过去)(7|七|30|三十)(?:天|日)(?:内)?|本月|今年|(?:历史|全量)(?:全部)?(?:订单)?/)
  if ([sinceLaunch, sinceOpen, shortWindow, range].filter(Boolean).length > 1 || (range && until)) return
  const window = sinceOpen ? 'since_launch_open' : range ? 'range' : !shortWindow ? 'since_launch'
    : shortWindow[0] === '本月' ? 'mtd' : shortWindow[0] === '今年' ? 'ytd'
    : /^(7|七)$/.test(shortWindow[1] ?? '') ? 'last_7_days' : shortWindow[1] ? 'last_30_days' : 'all'
  const tests = take(/(排除|剔除|包含|包括)试驾车/)
  const internal = take(/(排除|剔除|包含|包括)内部测试单/)
  const order = take(new RegExp(`(?:仅|只统计|仅统计)?(${[...orderTypes].sort((a, b) => b.length - a.length).join('|')})(?:订单|口径)?`))
  const grouping = take(/(?:按动力(?:类型)?拆分|分别按动力(?:类型)?|分动力(?:类型)?)/)
  const power = take(/增程|纯电/)
  const dimension = [
    ['seat_count', /五(?:座)?(?:\/|、|和|与)?六座|5(?:座)?(?:\/|、|和|与)?6座|座位(?:数)?|座椅/],
    ['product_version', /(?:各车型)?款式|配置版本|产品版本/],
    ['power_type', /动力类型/],
    ['order_type', /订单类型/],
    ['内饰', /内饰(?:颜色)?(?:选配)?/],
    ['外饰', /外饰(?:颜色)?/],
    ['轮毂', /轮毂/],
  ] as const
  const named = dimension.filter(([, pattern]) => take(pattern))
  const code = take(/config:[a-z0-9_-]+/i)
  const attr = !named.length && !code ? take(/配置属性[「“"]([^」”"]+)[」”"]/) : undefined
  const dim = code ? input.match(/config:[a-z0-9_-]+/i)?.[0] : attr?.[1] ?? named[0]?.[0]
  if (power?.[0] === '纯电' && 'generation' in vehicle && vehicle.generation === 'LS8') return
  if (!dim || named.length + Number(!!code) > 1) return
  if (!clean(/(?:的)?(?:订单)?(?:占比|比例|mix|分布)|按(?:维度)?|配置(?:维度)?|订单(?:里面|中)?|里面|目前|现在|的|各|中|至今|谢谢|吗|数据截止(?:时间)?|分母|覆盖率|缺失(?:数|量)?|冲突(?:数|量)?|和|与|及/g)) return
  const inclusion = (match: RegExpExecArray | null) => !match ? undefined : /包含|包括/.test(match[1]!) ? 'include' : 'exclude'
  return queryCommand(job, {
    ...vehicle, dimension: dim, metric, time_window: window, start_date: range?.[1], end_date: range?.[2] ?? until?.[1],
    order_type: order?.[1], test_drives: inclusion(tests), internal_test_orders: inclusion(internal),
    group_by: grouping ? 'power_type' : undefined, power_type: power?.[0],
  })
}
