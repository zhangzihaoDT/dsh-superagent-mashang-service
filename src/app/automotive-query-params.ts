import { z } from 'zod'

export const automotiveLabels = {
  'auto-market-overview': '全国汽车市场销量、同比及新能源渗透率',
  'auto-brand-sales': '品牌月销量',
  'auto-brand-breakdown': '品牌月销量分车型组成',
  'auto-model-sales': '车型月销量',
  'auto-model-energy-sales': '车型指定动力月销量',
  'auto-model-ranking': '月度车型销量排名',
  'auto-brand-ranking': '月度品牌销量排名',
  'auto-geo-sales': '区域市场销量',
  'auto-price-segment': '价格带销量结构',
  'auto-product-segment': '产品细分市场销量结构',
  'auto-sales-trend': '按市场、品牌、车型、地域、价格或产品主题查询月度销量趋势',
  'auto-dataset-status': '汽车上险数据覆盖月份与可用性',
} as const
export type AutomotiveId = keyof typeof automotiveLabels
export const automotiveIds = Object.keys(automotiveLabels) as AutomotiveId[]
export const isAutomotive = (job: string): job is AutomotiveId => Object.hasOwn(automotiveLabels, job)
export type AutomotiveCommand = { job: AutomotiveId; params: Record<string, string | number> }

const month = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/)
const name = z.string().trim().min(1).max(200)
const optional = name.optional()
const base = { month, dimension: optional, energy: optional }
const model = { ...base, brand: optional, model: optional, segment: optional }
const geography = { region: optional, province: optional, city: optional }
const price = { price_band: optional, price_grain: z.enum(['5w', '10w']).optional() }
const limit = z.number().int().positive().optional()
const topicFields = {
  market: [], brand: ['brand'], model: ['model', 'brand', 'segment'], geo: Object.keys(geography),
  price: Object.keys(price), product: ['segment'],
}
export const automotiveSchemas = {
  'auto-dataset-status': z.strictObject({}),
  'auto-market-overview': z.strictObject({ month }),
  'auto-brand-sales': z.strictObject({ month, dimension: optional, brand: name }),
  'auto-brand-breakdown': z.strictObject({ ...model, brand: name }),
  'auto-model-sales': z.strictObject({ ...model, model: name }),
  'auto-model-energy-sales': z.strictObject({ ...model, model: name, energy: name }),
  'auto-model-ranking': z.strictObject({ ...model, limit }),
  'auto-brand-ranking': z.strictObject({ month, dimension: optional, brand: optional, limit }),
  'auto-geo-sales': z.strictObject({ ...base, ...geography }),
  'auto-price-segment': z.strictObject({ ...base, ...price }),
  'auto-product-segment': z.strictObject({ ...base, segment: optional }),
  'auto-sales-trend': z.strictObject({
    ...model, ...price, ...geography, topic: z.enum(['market', 'brand', 'model', 'geo', 'price', 'product']),
    month: month.optional(), start_month: month.optional(), end_month: month.optional()
  })
    .refine(p => p.month ? !p.start_month && !p.end_month : !!p.start_month && !!p.end_month && p.start_month <= p.end_month)
    .refine(p => Object.keys(p).every(k => ['topic', 'month', 'start_month', 'end_month', 'dimension', ...topicFields[p.topic]].includes(k)
      || (k === 'energy' && p.topic !== 'brand'))),
} satisfies Record<AutomotiveId, z.ZodType>

export function automotiveCommand(job: AutomotiveId, input: unknown): AutomotiveCommand | undefined {
  const parsed = automotiveSchemas[job].safeParse(input)
  if (parsed.success) return { job, params: parsed.data as AutomotiveCommand['params'] }
}

// Match whole, single-purpose utterances. Entity names are preserved for Service alias/ambiguity checks.
export function automotiveIntent(input: string): AutomotiveCommand | undefined {
  const text = input.normalize('NFKC').trim().replace(/^(?:请)?(?:帮我)?(?:列出|查询|查看|统计|给出)/, '').trim()
    .replace(/[。?？]$/, '').trim()
  if (/^(?:汽车|上险|汽车上险)(?:销量)?数据(?:集状态|覆盖月份|覆盖范围)$/.test(text)) return automotiveCommand('auto-dataset-status', {})
  const dates = [...text.matchAll(/(?<!\d)(\d{4}|\d{2})\s*(?:年\s*(\d{1,2})\s*月|-(\d{2}))(?!\d)/g)]
  if (!dates.length || dates.length > 2) return
  const months = dates.map(m => (m[1]!.length === 2 ? '20' : '') + m[1] + '-' + (m[2] ?? m[3])!.padStart(2, '0'))
  let rest = text
  for (const date of dates) rest = rest.replace(date[0], '@')
  const trend = /^(全国市场|品牌|车型|区域|价格带|产品细分)\s*@(?:\s*(?:至|到|~)\s*@)?\s*(?:的)?销量趋势$/.exec(rest)
  if (trend) {
    const topics: Record<string, string> = { 全国市场: 'market', 品牌: 'brand', 车型: 'model', 区域: 'geo', 价格带: 'price', 产品细分: 'product' }
    return automotiveCommand('auto-sales-trend', { topic: topics[trend[1]!], ...(months.length === 1 ? { month: months[0] } : { start_month: months[0], end_month: months[1] }) })
  }
  if (dates.length !== 1) return
  const period = { month: months[0] }
  const subject = rest.replace(/\s*@\s*/, '').trim()
  const simple: Record<string, AutomotiveId> = {
    全国汽车市场概况: 'auto-market-overview', 全国市场销量概览: 'auto-market-overview',
    区域市场销量: 'auto-geo-sales', 价格带销量结构: 'auto-price-segment', 产品细分市场销量结构: 'auto-product-segment'
  }
  if (Object.hasOwn(simple, subject)) return automotiveCommand(simple[subject]!, period)
  const ranking = /^(品牌|车型)销量排名(?:前\s*(\d+)\s*(?:名)?)?$/.exec(subject)
  if (ranking) return automotiveCommand(ranking[1] === '品牌' ? 'auto-brand-ranking' : 'auto-model-ranking',
    { ...period, ...(ranking[2] ? { limit: Number(ranking[2]) } : {}) })
  const entity = /^([\p{L}\p{N}+· -]{1,40}?)(?:的)?(?:上险)?销量(数据组成|组成|分车型明细)?$/u.exec(subject)
  if (!entity || /对比|以及|并|和|还是|为什么|分析|及其|分别|全国|排名|增长/.test(entity[1]!)) return
  const label = entity[1]!.trim()
  const namedModel = /^车型\s*(.+?)(?:\s+(BEV|PHEV|EREV|FCEV|NEV|OTHER))?$/i.exec(label)
  if (namedModel && !entity[2]) return automotiveCommand(namedModel[2] ? 'auto-model-energy-sales' : 'auto-model-sales',
    { ...period, model: namedModel[1]!.trim(), ...(namedModel[2] ? { energy: namedModel[2].toUpperCase() } : {}) })
  if (namedModel || (!/^品牌\s*./.test(label) && !/汽车$/.test(label) && label !== '小鹏')) return
  return automotiveCommand(entity[2] ? 'auto-brand-breakdown' : 'auto-brand-sales', { ...period, brand: label.replace(/^品牌\s*/, '') })
}
