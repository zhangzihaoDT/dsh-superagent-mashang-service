import { z } from 'zod'
import type { Trigger } from '../core/index.ts'
import { CPCA_JOB } from './managed-projects.ts'

export function wechatArticleUrl(value: string): string | undefined {
  if (value.length > 4096 || !/^https:\/\/mp\.weixin\.qq\.com\//i.test(value) || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return
  const url = URL.parse(value)
  if (!url || url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password ||
    !(/^\/s\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) || (url.pathname === '/s' && url.search))) return
  url.hash = ''
  return url.href.length <= 4096 ? url.href : undefined
}

export const CpcaParamsSchema = z.object({
  mode: z.enum(['dry-run', 'refresh']).default('dry-run'),
  date: z.union([z.literal('latest'), z.iso.date()]).default('latest'),
  url: z.string().transform((value, ctx) => {
    const url = wechatArticleUrl(value)
    if (url) return url
    ctx.addIssue({ code: 'custom', message: '需要 HTTPS 微信公众号原文地址' })
    return z.NEVER
  }).optional(),
  redraw: z.literal('preview').optional(),
  preflight_if_current: z.literal(true).optional(),
}).strict().refine(params => (params.mode !== 'refresh' && !params.url) || params.date === 'latest', {
  message: '官网更新及微信摄入仅支持 latest',
}).refine(params => !params.preflight_if_current || (params.mode === 'refresh' && !params.redraw), {
  message: '条件预检需要 refresh 且不能同时指定 redraw',
}).transform(({ mode, date, url, redraw, preflight_if_current }) => {
  return { mode, date, ...(url && { url }), ...(redraw && { redraw }),
    ...(preflight_if_current && { preflight_if_current }) }
})
export type CpcaParams = z.output<typeof CpcaParamsSchema>

/** Match complete commands from addressed humans. Never interpret quoted or attached material as an instruction. */
export const requestText = (trigger: Trigger) =>
  (typeof trigger.meta.taskDirectiveText === 'string' ? trigger.meta.taskDirectiveText
    : typeof trigger.meta.authorText === 'string' ? trigger.meta.authorText : trigger.text).trim()

export function standaloneText(trigger: Trigger, allowNonHuman = false): string | undefined {
  if ((!trigger.human && !allowNonHuman) || !trigger.addressed || trigger.meta.forwarded) return
  const text = requestText(trigger)
  return text && !/^[>＞]/.test(text) ? text : undefined
}

export function cpcaIntent(trigger: Trigger, allowNonHuman = false): { params?: CpcaParams } | undefined {
  const text = standaloneText(trigger, allowNonHuman)
  if (!text) return
  if (trigger.human && trigger.source === 'feishu' && !trigger.meta.attachment &&
    /^(?:请\s*)?生成最新一期(?:的)?乘用车市场周报[。！!]?$/u.test(text)) return cpcaNaturalParams(text)
  const tokens = text.split(/\s+/)
  const prefix = /^(?:\/job|run)$/i.test(tokens[0]!.normalize('NFKC')) ? 1 : 0
  if (tokens[prefix]?.normalize('NFKC').toLowerCase() === CPCA_JOB) {
    const values: Record<string, string> = Object.create(null)
    for (const arg of tokens.slice(prefix + 1)) {
      const match = /^([^=＝]+)[=＝](\S+)$/.exec(arg)
      const name = match?.[1]?.normalize('NFKC')
      if (!name || !/^(date|mode|url|redraw|preflight_if_current)$/.test(name) || Object.hasOwn(values, name)) return {}
      values[name] = name === 'url' ? match![2]! : match![2]!.normalize('NFKC')
    }
    const { preflight_if_current, ...args } = values
    if (preflight_if_current !== undefined && preflight_if_current !== 'true') return {}
    return checked({ ...args, ...(preflight_if_current && { preflight_if_current: true }) })
  }
}

function checked(input: unknown): { params?: CpcaParams } {
  const parsed = CpcaParamsSchema.safeParse(input)
  return parsed.success && !(parsed.data.url && parsed.data.mode === 'dry-run') ? { params: parsed.data } : {}
}

const cpcaSubject = /乘联(?:会|分会)|乘用车市场零售|乘用车零售|乘用车市场周报|乘用车周报|\bCPCA\b/i
const urls = /https?:\/\/[^\s，。；！？、）】》<>]+/gi
export const requestUrls = (text: string) => [...text.matchAll(urls)].map(match => match[0].replace(/[),.;!?]+$/, ''))

/** Resolve parameters from the original request after a model picks CPCA. Model output never supplies parameters or authorization. */
export function cpcaNaturalParams(text: string): { params?: CpcaParams } {
  const links = requestUrls(text)
  const wording = text.replace(urls, ' ').normalize('NFKC')
    .replace(/(?:不要|无需|不必|禁止|不需要|不)\s*(?:生成(?:图片|海报)|绘图|出图|重绘|渲染|(?:正式)?发布|(?:正式)?交付)(?:[和或与及、](?:(?:正式)?(?:发布|交付)|生成(?:图片|海报)))*/g, '')
  if (!cpcaSubject.test(wording)) return {}
  const skipRefresh = /(?:不要|无需|不必|禁止|不需要|不|仅预检|只预检)\s*(?:更新|刷新|摄入|导入|同步)|\b(?:do not|don't)\s+(?:refresh|ingest|update)\b/i.test(wording)
  const wantsRefresh = !skipRefresh && /(?:更新|刷新|摄入|导入|同步)|\b(?:refresh|ingest|update)\b/i.test(wording)
  const negativeImage = /(?:不要|无需|不必|禁止|不需要|不)\s*(?:生成|制作|做|出图|绘图|重绘|渲染)[^,，。；;!?\n]{0,20}(?:周报|简报|海报|图片|图)/.test(text)
  const redrawVerb = /(?:生成|重绘|出图|绘图|渲染|制作|做图)/.test(wording)
  const redrawObject = /(?:周报|简报|海报|图片)/.test(wording)
  const redrawBlocked = negativeImage || links.length > 0 ||
    /\b\d{4}-\d{2}-\d{2}\b/.test(wording) ||
    /(?:如何|怎么|怎样|为什么|解释|说明|教程|步骤|能否|可否|是否|可以吗)/.test(wording) ||
    /(?:发布|交付|推送|审批|批准|对比|预测|分析原因|取消|停止)/.test(wording)
  if (redrawVerb && redrawObject && !redrawBlocked)
    return checked({ mode: wantsRefresh ? 'refresh' : 'dry-run', date: 'latest', redraw: 'preview' })
  if (/出图|绘图|重绘|渲染|(?:图片|海报)|发布|交付|推送|审批|批准|对比|预测|分析原因|取消|停止/.test(wording)) return {}
  const refresh = !skipRefresh && /(?:^|[,，。；;\n])\s*(?:请\s*)?(?:(?:更新|刷新|摄入|导入|同步)\s*(?:CPCA|[^,，。；;！？\n]{0,28}(?:数据|简报|文章|原文))|(?:refresh|ingest|update)\b)/i.test(wording)
  const preflight = /预检|准备[^，。；！？\n]{0,18}简报|生成\s*全国乘用车市场零售简报|\bpreflight\b/i.test(wording)
  if (!refresh && !preflight) return {}
  const fromArticle = /(?:微信|公众号|这篇|文章|原文|下文|链接)/.test(wording) || links.length > 0
  if (fromArticle && (!refresh || links.length !== 1 || !wechatArticleUrl(links[0]!))) return {}
  const dates = [...new Set(wording.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])]
  if (dates.length > 1) return {}
  return checked({ mode: refresh ? 'refresh' : 'dry-run', date: dates[0] ?? 'latest',
    ...(fromArticle && { url: links[0] }), ...(refresh && preflight && { preflight_if_current: true }) })
}
