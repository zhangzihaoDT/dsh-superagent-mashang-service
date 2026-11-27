/** Native order configuration query on a Data Prepare copy snapshot. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'query.py')

export const name = 'order-config-ratio'
export const inject = ['tools']

export const Config = z.object({
  repoRoot: z.string().default(''),
  stateDir: z.string().default(''),
  python: z.string().default(''),
  maxAgeHours: z.number().default(24),
  allowRefresh: z.boolean().default(false),
})

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      // Ignore and try the next candidate.
    }
  }
  return ''
}

function resolveBusinessRoot(config) {
  return firstExisting([
    config.repoRoot?.trim(),
    process.env.DSH_SUPERAGENT_BUSINESS_ROOT?.trim(),
    join(homedir(), 'Documents', 'github', 'mashang-service'),
  ])
}

function resolvePython(config, businessRoot) {
  if (config.python?.trim()) return config.python.trim()
  const candidate = join(businessRoot, '.venv', 'bin', 'python')
  return existsSync(candidate) ? candidate : 'python3'
}

function renderReport(value) {
  const markdown = value?.result?.markdown
  if (typeof markdown === 'string' && markdown.trim()) return markdown.trim()
  const summary = value?.summary
  if (typeof summary === 'string' && summary.trim()) return summary.trim()
  return '订单配置占比查询完成，但结果中没有可渲染的摘要。'
}

export function apply(ctx, config) {
  const settings = {
    repoRoot: config?.repoRoot ?? '',
    python: config?.python ?? '',
    maxAgeHours: Number(config?.maxAgeHours ?? 24),
  }

  // Declare this query's data needs to the data-preparation plugin when it is
  // present; that plugin then reuses or creates the matching read-only snapshot.
  const requirements = {
    datasets: ['order_data', 'config_attribute'],
    definitions: ['business_definition', 'metrics', 'config_semantics'],
    consumer: 'order_config_ratio',
    description: '订单配置占比查询：订单表、配置表与车型/指标口径',
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['dataPreparation'], child => {
      const service = child.get('dataPreparation')
      if (service?.declare) child.effect(() => service.declare('order_config_ratio', requirements))
    })
  }

  ctx.tools.register(defineTool({
    name: 'order_config_ratio',
    description:
      '查询车型/代际的订单配置占比，一次完成：解析车型、指标与配置维度（复用 shared/schema 权威定义）；' +
      '通过 Data Prepare 绑定只读 copy 快照，使用 Service 的订单配置 Mix；' +
      '返回占比、分母、缺失数、过滤规则、快照与来源。' +
      '适用于“LS8 NEO 锁单五六座占比”“小F纯电与增程五六座占比”“LS8 内饰占比”等问题。' +
      'dimension 支持 seat_count、power_type、product_version、order_type，或配置属性名（内饰/外饰/轮毂/方向盘/已选等）。' +
      '生产刷新由独立、受权的 business_job 执行。',
    parameters: {
      vehicle: {
        type: 'string',
        required: true,
        description: '车型或代际，例如 "LS8 NEO"、"LS8"、"CM3"、"LS6"（LS6 表示全系）。按 business_definition.series_group_logic 解析。',
      },
      metric: {
        type: 'string',
        description: '指标，例如普通锁单 locked_orders、留存锁单 retained_locked_orders、delivered_orders、invoiced_orders。默认 locked_orders。',
      },
      dimension: {
        type: 'string',
        description: '配置维度：seat_count（默认）、power_type、product_version、order_type，或配置属性名（内饰、外饰、轮毂、方向盘、已选、激光雷达等）。',
      },
      group_by: {
        type: 'string',
        enum: ['power_type'],
        description: '按动力类型拆分座位占比（dimension=seat_count），各动力独立计算分母，并列出代际明细。',
      },
      refresh: {
        type: 'boolean',
        description: '兼容旧调用的字段，仅接受 false。',
      },
      start_date: {
        type: 'string',
        description: '可选开始日期 YYYY-MM-DD；省略时按上市日（无上市日按预售起点）计算。',
      },
      end_date: {
        type: 'string',
        description: '可选结束日期 YYYY-MM-DD（含当日）；省略时取数据截止日。',
      },
      time_window: {
        type: 'string',
        description: 'since_launch（默认）、since_launch_open（仅锁单：按各代上市监控开放时刻，排除内部测试单）、all、last_7_days、last_30_days、mtd、ytd。since_launch_open 可加 end_date，不接受 start_date。',
      },
      order_type: {
        type: 'string',
        description: '可选订单类型过滤，例如 用户车、试驾车。默认不过滤（与锁单量官方口径一致）。',
      },
      exclude_test_orders: {
        type: 'boolean',
        description: '是否排除试驾车（order_type=试驾车）。默认 false。',
      },
      power_type: { type: 'string', enum: ['增程', '纯电'], description: '限定座位 Mix 的动力类型。' },
      test_drives: { type: 'string', enum: ['include', 'exclude'] },
      internal_test_orders: { type: 'string', enum: ['include', 'exclude'] },
      city: {
        type: 'string',
        description: '可选上牌城市过滤（license_city）。',
      },
      snapshot_dir: {
        type: 'string',
        description: '可选：指定快照目录。刷新后用 business_job 返回的 snapshot.directory（snapshot_path 则是清单文件）。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
      },
      render: (_args, value) => [{ type: 'text', text: renderReport(value) }],
    },
    timeoutMs: 900_000,
    async execute(args, exec) {
      if (args.refresh) throw new Error('配置查询只读，刷新请使用独立受权 Business Job。')
      const businessRoot = resolveBusinessRoot(settings)
      if (!businessRoot) throw new Error('Service 仓库不可用')
      const service = typeof ctx.get === 'function' ? ctx.get('dataPreparation') : undefined
      if (!service?.ensure) throw new Error('配置查询需要 Data Prepare')
      const snapshotDirectory = args.snapshot_dir
        ? args.snapshot_dir.endsWith('/snapshot.json') ? dirname(args.snapshot_dir) : args.snapshot_dir
        : undefined
      const result = await service.ensure('order_config_ratio', {
        signal: exec.signal, copyOnly: true, definitionRoot: businessRoot, snapshotDirectory,
      })
      if (result.status === 'incomplete' || !result.snapshot?.directory) {
        throw new Error((result.warnings ?? []).join('；') || '数据准备未完成')
      }
      const prepared = {
        snapshot_id: result.snapshot_id,
        directory: result.snapshot.directory,
        reused: Boolean(result.reused),
        derived: Boolean(result.derived),
        status: result.status,
        coverage: result.coverage,
        freshness: result.freshness,
      }
      const request = {
        vehicle: args.vehicle,
        metric: args.metric || 'locked_orders',
        dimension: args.dimension || 'seat_count',
        group_by: args.group_by || null,
        start_date: args.start_date || null,
        end_date: args.end_date || null,
        time_window: args.time_window || null,
        order_type: args.order_type || null,
        exclude_test_orders: Boolean(args.exclude_test_orders),
        city: args.city || null,
        power_type: args.power_type,
        test_drives: args.test_drives,
        internal_test_orders: args.internal_test_orders,
        snapshot_dir: prepared.directory,
        business_root: businessRoot,
        python: resolvePython(settings, businessRoot),
        max_age_hours: settings.maxAgeHours,
      }

      let stdout
      try {
        const result = await execFileAsync(
          request.python,
          ['-B', SCRIPT, '--request', JSON.stringify(request)],
          {
            cwd: businessRoot,
            timeout: 180_000,
            maxBuffer: 32 * 1024 * 1024,
            signal: exec.signal,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          },
        )
        stdout = result.stdout
      } catch (error) {
        const stderr = String(error?.stderr || '').trim()
        const detail = stderr ? `：${stderr.slice(-1200)}` : ''
        throw new Error(`order_config_ratio 后端执行失败${detail}`)
      }

      let payload
      try {
        payload = JSON.parse(stdout)
      } catch {
        throw new Error(`order_config_ratio 后端返回了非 JSON 输出：${String(stdout).slice(-800)}`)
      }
      if (payload?.status === 'error') {
        const error = payload.error || {}
        const available = error.available || error.available_dimensions || error.candidates
        const suffix = Array.isArray(available) && available.length
          ? ` 可用值：${available.slice(0, 30).join('、')}`
          : ''
        throw new Error(`${error.code || 'QUERY_ERROR'}: ${error.message || '查询失败'}${suffix}`)
      }
      payload.data_prep = prepared
      if (prepared.status === 'stale') {
        payload.warnings = [...(Array.isArray(payload.warnings) ? payload.warnings : []), '数据准备快照已超过新鲜度阈值，结果包含实际数据截止时间。']
      }
      return payload
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `订单配置占比 · ${args.vehicle || ''} · ${args.dimension || 'seat_count'}`,
        kind: 'other',
        rawInput: args,
      }
    },
  }))
}
