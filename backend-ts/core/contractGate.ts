/**
 * 机器可读契约与实现一致性检查。
 *
 * 规划阶段要求跨前后端计划在「约定」中附带 OpenAPI JSON。系统从这里生成
 * TypeScript / Java 类型，并在开发任务交付、最终收口时检查实现是否仍然符合契约。
 *
 * 这里刻意只做确定性的静态检查，不调用模型：
 *   · OpenAPI 结构、$ref、路径数量；
 *   · Spring Controller 的路径 / 方法 / 查询参数；
 *   · Java record DTO 与 TypeScript interface 的字段名；
 *   · 前端 request 调用是否指向契约路径。
 *
 * 它不是完整的 Java/TypeScript 编译器，因此只报告能够确定的问题；运行时接口仍由
 * smoke gate 验证。
 */
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { extname, join, relative } from 'node:path'
import { SKIP_DIRS } from './ignoreDirs.ts'

export interface ContractTask {
  id: string
  owner: string
  ask?: string
  role?: string
  phase?: 'dev' | 'test'
  deps?: string[]
  deliverable?: string[]
}

export interface MachineContract {
  openapi?: string
  swagger?: string
  info?: Record<string, unknown>
  paths: Record<string, Record<string, unknown>>
  components?: {
    schemas?: Record<string, JsonSchema>
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface JsonSchema {
  $ref?: string
  type?: string | string[]
  format?: string
  enum?: unknown[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  allOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  nullable?: boolean
  [key: string]: unknown
}

export interface ContractMaterialization {
  ok: boolean
  dir: string
  files: string[]
  schemaNames: string[]
  error?: string
}

export interface ContractAudit {
  ok: boolean
  checked: number
  issues: string[]
  detail: string
}

type Scope = 'backend' | 'frontend' | 'all'

interface Operation {
  path: string
  method: string
  spec: Record<string, unknown>
}

interface JavaModel {
  name: string
  fields: JavaField[]
  file: string
}

interface JavaField {
  name: string
  type: string
  min?: number
  max?: number
}

interface JavaEndpoint {
  path: string
  method: string
  bodyType?: string
  query: string[]
  returnType: string
  file: string
}

interface TsModel {
  name: string
  fields: Map<string, string>
  file: string
}

interface TsCall {
  path: string
  method: string
  responseType?: string
  requestType?: string
  query: string[]
  file: string
}

function stringValue(raw: string): string {
  const hit =
    /(?:value|path)\s*=\s*["']([^"']+)["']/.exec(raw) ??
    /["']([^"']*)["']/.exec(raw)
  return hit?.[1] ?? ''
}

function annotationName(raw: string, fallback: string): string {
  const explicit = /\b(?:name|value)\s*=\s*["']([^"']+)["']/.exec(raw)?.[1]
  if (explicit) return explicit
  // @RequestParam("keyword") 的位置参数；没有位置参数时用 Java 形参名。
  return /^\s*["']([^"']+)["']/.exec(raw)?.[1] || fallback
}

function joinPath(base: string, child: string): string {
  const left = `/${String(base || '').replace(/^\/+|\/+$/g, '')}`
  const right = `/${String(child || '').replace(/^\/+|\/+$/g, '')}`
  const path = `${left === '/' ? '' : left}${right === '/' ? '' : right}` || '/'
  return path.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/'
}

function normalizePath(path: string): string {
  const clean = String(path || '/')
    .split('?')[0]
    .replace(/\/+/g, '/')
    .replace(/\$\{[^}]+\}/g, '{param}')
    .replace(/\{[^}]+\}/g, '{param}')
    .replace(/\/$/, '')
  return clean || '/'
}

function normalizeName(name: string): string {
  return String(name || '')
    .replace(/(?:Response|Request|Payload|Dto|DTO|Entity|VO)$/g, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
}

function sameFieldName(a: string, b: string): boolean {
  // JSON 字段名是线上协议：doneAt 与 done_at 不是同一个字段，不能归一化后放行。
  return String(a ?? '') === String(b ?? '')
}

function splitTopLevel(raw: string, separator = ','): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if ('<([{'.includes(ch)) depth += 1
    else if ('>)]}'.includes(ch)) depth = Math.max(0, depth - 1)
    if (ch === separator && depth === 0) {
      const part = raw.slice(start, i).trim()
      if (part) out.push(part)
      start = i + 1
    }
  }
  const tail = raw.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

function extractJsons(text: string): Array<{ value: unknown; start: number }> {
  const out: Array<{ value: unknown; start: number }> = []
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fence.exec(text))) {
    try {
      out.push({ value: JSON.parse(match[1].trim()), start: match.index })
    } catch {
      /* 普通代码块不是契约，继续找下一个 */
    }
  }
  return out
}

function isOpenApi(value: unknown): value is MachineContract {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  return Boolean(obj.openapi || obj.swagger) && Boolean(obj.paths && typeof obj.paths === 'object')
}

/** 从计划 Markdown 中提取 OpenAPI 文档。只接受真正的 JSON 代码块。 */
export function extractMachineContract(markdown: string): {
  contract: MachineContract | null
  error: string
} {
  for (const item of extractJsons(String(markdown ?? ''))) {
    if (isOpenApi(item.value)) return { contract: item.value, error: '' }
  }
  return {
    contract: null,
    error: '没有找到 OpenAPI JSON 代码块（必须以 ```json 开头，包含 openapi/swagger 和 paths）',
  }
}

export function isCrossStackPlan(tasks: ContractTask[]): boolean {
  const dev = (tasks ?? []).filter((task) => task.phase !== 'test')
  const text = (task: ContractTask): string =>
    [task.role, task.ask, ...(task.deliverable ?? [])].filter(Boolean).join(' ')
  const frontend = /前端|frontend|\bvue\b|\breact\b|\.vue\b|\.tsx?\b/i
  const backend = /后端|backend|java|spring|pom\.xml/i
  const hasFrontend = dev.some((task) => frontend.test(text(task)))
  const hasBackend = dev.some((task) => backend.test(text(task)))
  return hasFrontend && hasBackend
}

function collectRefs(value: unknown, out: string[] = []): string[] {
  if (!value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out)
    return out
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === '$ref' && typeof child === 'string') out.push(child)
    else collectRefs(child, out)
  }
  return out
}

/** 计划审批前的确定性契约校验；跨前后端计划没有机器契约会直接退回模型。 */
export function validatePlanContract(markdown: string, tasks: ContractTask[]): string[] {
  if (!isCrossStackPlan(tasks)) return []
  const { contract, error } = extractMachineContract(markdown)
  const issues: string[] = []
  if (!contract) {
    issues.push(`跨前后端计划缺少机器可读接口契约：${error}。`)
  }
  const hasRuntimeRecipe = tasks.some((task) =>
    (task.deliverable ?? []).some(
      (file) => String(file).replace(/\\/g, '/').replace(/^\.\//, '') === '.agentteams/test.json',
    ),
  )
  if (!hasRuntimeRecipe) {
    issues.push(
      '跨前后端计划缺少 `.agentteams/test.json`：最终验收需要真实登录、列表和 CRUD 探针，不能只检查文件存在。',
    )
  }
  if (!contract) return issues
  const operations = flattenOperations(contract)
  if (!operations.length) issues.push('OpenAPI 契约没有任何接口操作（paths 为空）。')
  const schemas = contract.components?.schemas ?? {}
  for (const ref of collectRefs(contract)) {
    if (!ref.startsWith('#/components/schemas/')) {
      issues.push(`契约引用了当前不支持的外部 $ref：${ref}`)
      continue
    }
    const schema = ref.slice('#/components/schemas/'.length)
    if (!schemas[schema]) issues.push(`契约 $ref 指向不存在的 schema：${schema}`)
  }
  for (const op of operations) {
    const responses = op.spec.responses
    if (!responses || typeof responses !== 'object' || !Object.keys(responses).length) {
      issues.push(`${op.method.toUpperCase()} ${op.path} 没有定义 responses。`)
    }
  }
  return issues
}

function flattenOperations(contract: MachineContract): Operation[] {
  const out: Operation[] = []
  for (const [path, methods] of Object.entries(contract.paths ?? {})) {
    if (!methods || typeof methods !== 'object') continue
    for (const [method, spec] of Object.entries(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) continue
      if (!spec || typeof spec !== 'object') continue
      out.push({ path: normalizePath(path), method: method.toLowerCase(), spec: spec as Record<string, unknown> })
    }
  }
  return out
}

function tsType(schema: JsonSchema | undefined, indent = 0): string {
  if (!schema) return 'unknown'
  if (schema.$ref) return schema.$ref.split('/').pop() || 'unknown'
  if (schema.enum?.length) return schema.enum.map((v) => JSON.stringify(v)).join(' | ')
  if (schema.oneOf?.length) return schema.oneOf.map((item) => tsType(item, indent)).join(' | ')
  if (schema.anyOf?.length) return schema.anyOf.map((item) => tsType(item, indent)).join(' | ')
  if (schema.allOf?.length) return schema.allOf.map((item) => tsType(item, indent)).join(' & ')
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  const nullable = schema.nullable || types.includes('null')
  const nonNull = types.filter((type) => type !== 'null')
  const one = (type: string | undefined): string => {
    if (type === 'string' || type === 'number' || type === 'integer' || type === 'boolean') return type
    if (type === 'array') return `Array<${tsType(schema.items, indent)}>`
    if (type === 'object' || schema.properties) {
      const required = new Set(schema.required ?? [])
      const lines = Object.entries(schema.properties ?? {}).map(
        ([name, child]) =>
          `${' '.repeat(indent + 2)}${JSON.stringify(name)}${required.has(name) ? '' : '?'}: ${tsType(child, indent + 2)}`,
      )
      return lines.length ? `{\n${lines.join('\n')}\n${' '.repeat(indent)}}` : 'Record<string, unknown>'
    }
    return 'unknown'
  }
  const base = nonNull.length === 1 ? one(nonNull[0]) : nonNull.length ? nonNull.map(one).join(' | ') : one(undefined)
  return nullable ? `${base} | null` : base
}

/** 从 OpenAPI components.schemas 生成前端合同类型。 */
export function generateTypeScriptTypes(contract: MachineContract): string {
  const schemas = contract.components?.schemas ?? {}
  const lines = [
    '// 自动生成：来源 OPENAPI.json。不要手改；契约变更后重新生成。',
    '/* eslint-disable */',
    '',
  ]
  for (const [name, schema] of Object.entries(schemas)) {
    if (schema.enum?.length) {
      lines.push(`export type ${name} = ${schema.enum.map((v) => JSON.stringify(v)).join(' | ')}`)
      lines.push('')
      continue
    }
    if (schema.type === 'object' || schema.properties) {
      const required = new Set(schema.required ?? [])
      lines.push(`export interface ${name} {`)
      for (const [field, child] of Object.entries(schema.properties ?? {})) {
        lines.push(`  ${JSON.stringify(field)}${required.has(field) ? '' : '?'}: ${tsType(child, 2)}`)
      }
      lines.push('}')
      lines.push('')
      continue
    }
    lines.push(`export type ${name} = ${tsType(schema)}`)
    lines.push('')
  }
  return lines.join('\n').trimEnd() + '\n'
}

function javaType(schema: JsonSchema | undefined): string {
  if (!schema) return 'Object'
  if (schema.$ref) return schema.$ref.split('/').pop() || 'Object'
  if (schema.enum?.length) return 'String'
  if (schema.allOf?.length) return javaType(schema.allOf[0])
  if (schema.oneOf?.length || schema.anyOf?.length) return 'Object'
  const type = Array.isArray(schema.type) ? schema.type.find((v) => v !== 'null') : schema.type
  if (type === 'integer') return 'Long'
  if (type === 'number') return 'Double'
  if (type === 'boolean') return 'Boolean'
  if (type === 'array') return `java.util.List<${javaType(schema.items)}>`
  if (type === 'object' || schema.properties) return 'java.util.Map<String, Object>'
  return 'String'
}

/** 从 OpenAPI components.schemas 生成后端合同模型。 */
export function generateJavaTypes(contract: MachineContract): string {
  const schemas = contract.components?.schemas ?? {}
  const lines = [
    '// 自动生成：来源 OPENAPI.json。不要手改；契约变更后重新生成。',
    'import com.fasterxml.jackson.annotation.JsonProperty;',
    '',
    'public final class ContractTypes {',
    '  private ContractTypes() {}',
  ]
  for (const [name, schema] of Object.entries(schemas)) {
    if (schema.type !== 'object' && !schema.properties) continue
    const parts = Object.entries(schema.properties ?? {}).map(
      ([field, child]) =>
        `@JsonProperty(${JSON.stringify(field)}) ${javaType(child)} ${field.replace(/[^A-Za-z0-9_$]/g, '_')}`,
    )
    lines.push(`  public record ${name}(${parts.join(', ')}) {}`)
  }
  lines.push('}')
  return lines.join('\n') + '\n'
}

export function materializeContractObject(
  workspace: string,
  runId: string,
  contract: MachineContract,
): ContractMaterialization {
  const safeRun = String(runId || 'contract').replace(/[^A-Za-z0-9_.-]/g, '_')
  const dir = join(workspace, '.agentteams', safeRun)
  const generated = join(dir, 'generated')
  try {
    mkdirSync(generated, { recursive: true })
    const schemaNames = Object.keys(contract.components?.schemas ?? {})
    const files = [
      join(dir, 'OPENAPI.json'),
      join(dir, 'CONTRACT.json'),
      join(generated, 'api-contract.generated.ts'),
      join(generated, 'ContractTypes.java'),
    ]
    writeFileSync(files[0], JSON.stringify(contract, null, 2), 'utf8')
    writeFileSync(files[1], JSON.stringify(contract, null, 2), 'utf8')
    writeFileSync(files[2], generateTypeScriptTypes(contract), 'utf8')
    writeFileSync(files[3], generateJavaTypes(contract), 'utf8')
    return { ok: true, dir, files, schemaNames }
  } catch (e) {
    return {
      ok: false,
      dir,
      files: [],
      schemaNames: [],
      error: `写入契约文件失败：${String((e as Error)?.message ?? e).slice(0, 240)}`,
    }
  }
}

function walkFiles(root: string, suffixes: string[]): string[] {
  const out: string[] = []
  const visit = (dir: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= 1200) return
      if (entry.name.startsWith('.') && entry.name !== '.agentteams') continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        visit(join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      if (!suffixes.includes(extname(entry.name).toLowerCase())) continue
      out.push(join(dir, entry.name))
    }
  }
  visit(root)
  return out
}

function readText(path: string): string {
  try {
    if (statSync(path).size > 1_500_000) return ''
    return readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return ''
  }
}

function javaFieldOf(raw: string): JavaField | null {
  const clean = raw.replace(/@\w+(?:\([^)]*\))?/g, ' ').trim()
  const hit = /^(?:final\s+)?(.+?)\s+([A-Za-z_$][\w$]*)$/.exec(clean)
  if (!hit) return null
  const jsonName = /@JsonProperty\s*\(\s*["']([^"']+)["']/.exec(raw)?.[1]
  const min = Number(/@Min\s*\(\s*(-?\d+)\s*\)/.exec(raw)?.[1])
  const max = Number(/@Max\s*\(\s*(-?\d+)\s*\)/.exec(raw)?.[1])
  return {
    name: jsonName || hit[2],
    type: hit[1].trim(),
    ...(Number.isFinite(min) ? { min } : {}),
    ...(Number.isFinite(max) ? { max } : {}),
  }
}

function parseJavaModels(workspace: string): JavaModel[] {
  const models: JavaModel[] = []
  for (const file of walkFiles(workspace, ['.java'])) {
    const text = readText(file)
    const re = /\brecord\s+([A-Za-z_$][\w$]*)\s*\(([\s\S]*?)\)\s*(?:implements\s+[^{]+)?\{/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const fields = splitTopLevel(match[2]).map(javaFieldOf).filter((x): x is JavaField => Boolean(x))
      models.push({ name: match[1], fields, file })
    }
  }
  return models
}

function parseTsModels(workspace: string): TsModel[] {
  const models: TsModel[] = []
  for (const file of walkFiles(workspace, ['.ts', '.tsx'])) {
    if (file.replace(/\\/g, '/').includes('/generated/')) continue
    const text = readText(file)
    const re = /(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)[^{]*\{/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const bodyStart = re.lastIndex - 1
      let depth = 1
      let quote = ''
      let end = bodyStart + 1
      for (; end < text.length && depth > 0; end += 1) {
        const ch = text[end]
        if (quote) {
          if (ch === '\\') end += 1
          else if (ch === quote) quote = ''
          continue
        }
        if (ch === '"' || ch === "'" || ch === '`') {
          quote = ch
          continue
        }
        if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
      }
      const body = text.slice(bodyStart + 1, Math.max(bodyStart + 1, end - 1))
      const fields = new Map<string, string>()
      const fieldRe = /(?:^|[;\n])\s*(?:readonly\s+)?["']?([A-Za-z_$][\w$-]*)["']?\??\s*:\s*([^;\n]+)/g
      let field: RegExpExecArray | null
      while ((field = fieldRe.exec(body))) {
        fields.set(field[1], field[2].replace(/[,;]\s*$/, '').trim())
      }
      models.push({ name: match[1], fields, file })
      re.lastIndex = end
    }
  }
  return models
}

function parseJavaEndpoints(workspace: string): JavaEndpoint[] {
  const out: JavaEndpoint[] = []
  for (const file of walkFiles(workspace, ['.java'])) {
    const text = readText(file)
    const base = stringValue(/@RequestMapping\s*\(([^)]*)\)/.exec(text)?.[1] ?? '')
    const re =
      /@(Get|Post|Put|Delete|Patch)Mapping(?:\s*\(([^)]*)\))?[\s\S]*?\b(?:public|protected)\s+([\s\S]*?)\s+([A-Za-z_$][\w$]*)\s*\(([\s\S]*?)\)\s*(?:throws\s+[^{]+)?\{/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const method = match[1].toLowerCase()
      const child = stringValue(match[2] ?? '')
      const params = match[5]
      const body = /@RequestBody\s+(?:@\w+(?:\([^)]*\))?\s+)*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s+\w+/.exec(params)?.[1]
      const query: string[] = []
      const qre = /@RequestParam(?:\s*\(([^)]*)\))?\s+([A-Za-z_$][\w$<>?,. ]*)\s+([A-Za-z_$][\w$]*)/g
      let q: RegExpExecArray | null
      while ((q = qre.exec(params))) query.push(annotationName(q[1] ?? '', q[3]))
      out.push({
        path: normalizePath(joinPath(base, child)),
        method,
        ...(body ? { bodyType: body.split('.').pop() } : {}),
        query,
        returnType: match[3].trim(),
        file,
      })
    }
  }
  return out
}

function inferTsCallParamType(text: string, callStart: number, paramName: string): string | undefined {
  const before = text.slice(0, callStart)
  const functionHits = [
    ...before.matchAll(/(?:export\s+)?function\s+[A-Za-z_$][\w$]*\s*\(([^)]*)\)/g),
  ]
  const param = functionHits.at(-1)?.[1]?.match(
    new RegExp(`\\b${paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\??\\s*:\\s*([A-Za-z_$][\\w$]*(?:<[^>]+>)?)`),
  )?.[1]
  return param
}

function parseTsCalls(workspace: string): TsCall[] {
  const out: TsCall[] = []
  for (const file of walkFiles(workspace, ['.ts', '.tsx'])) {
    const text = readText(file)
    const re = /\brequest\s*<([^>]+)>\s*\(\s*\{([\s\S]*?)\}\s*\)/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const body = match[2]
      const rawUrl = /url\s*:\s*[`'"]([^`'"]+)[`'"]/.exec(body)?.[1]
      if (!rawUrl) continue
      const method = (/method\s*:\s*['"]([A-Za-z]+)['"]/.exec(body)?.[1] ?? 'GET').toLowerCase()
      const dataParam = /data\s*:\s*([A-Za-z_$][\w$]*)/.exec(body)?.[1]
      const paramsBlock = /params\s*:\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
      const paramsFields = paramsBlock
        .split(',')
        .map((part) => /^\s*["']?([A-Za-z_$][\w$-]*)["']?\s*:/.exec(part)?.[1])
        .filter((name): name is string => Boolean(name))
      const query = [
        ...[...body.matchAll(/\bparams\s*\.\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
        ...paramsFields,
      ]
      const responseType = match[1].trim().match(/([A-Za-z_$][\w$]*)\s*>$/)?.[1] ?? match[1].trim()
      out.push({
        path: normalizePath(rawUrl),
        method,
        responseType: responseType.split('<').pop()?.replace(/>/g, '').trim(),
        ...(dataParam
          ? { requestType: inferTsCallParamType(text, match.index, dataParam) }
          : {}),
        query: [...new Set(query)],
        file,
      })
    }
  }
  return out
}

function schemaFields(schema: JsonSchema | undefined): Map<string, JsonSchema> {
  if (!schema) return new Map()
  if (schema.$ref) return new Map()
  if (schema.allOf?.length) {
    const merged = new Map<string, JsonSchema>()
    for (const child of schema.allOf) {
      for (const [name, prop] of schemaFields(child)) merged.set(name, prop)
    }
    return merged
  }
  return new Map(Object.entries(schema.properties ?? {}))
}

function operationBodySchema(
  op: Operation,
  contract: MachineContract,
): { name: string; schema: JsonSchema } | null {
  const body = op.spec.requestBody as Record<string, unknown> | undefined
  const content = body?.content as Record<string, { schema?: JsonSchema }> | undefined
  const schema = content?.['application/json']?.schema
  if (!schema) return null
  const ref = schema.$ref?.split('/').pop()
  if (ref) return { name: ref, schema: contract.components?.schemas?.[ref] ?? schema }
  return { name: 'inline', schema }
}

function operationResponseSchema(
  op: Operation,
  contract: MachineContract,
): { name: string; schema: JsonSchema } | null {
  const responses = op.spec.responses as Record<string, unknown> | undefined
  for (const status of ['200', '201', '202', 'default']) {
    const response = responses?.[status] as Record<string, unknown> | undefined
    const content = response?.content as Record<string, { schema?: JsonSchema }> | undefined
    let schema = content?.['application/json']?.schema
    if (!schema) continue
    let topRef = schema.$ref?.split('/').pop() || ''
    const seen = new Set<string>()
    while (schema?.$ref) {
      const name = schema.$ref.split('/').pop() || ''
      if (!name || seen.has(name)) break
      seen.add(name)
      const next = contract.components?.schemas?.[name]
      if (!next) break
      schema = next
    }
    const props = schemaFields(schema)
    const data = props.get('data')
    if (data?.$ref) {
      const name = data.$ref.split('/').pop() || ''
      return { name, schema: contract.components?.schemas?.[name] ?? data }
    }
    if (topRef) return { name: topRef, schema }
    topRef = inferRootName(schema)
    const name = Object.keys(contract.components?.schemas ?? {}).find(
      (candidate) => normalizeName(candidate) === normalizeName(topRef),
    )
    return { name: name || 'inline', schema }
  }
  return null
}

function inferRootName(schema: JsonSchema | undefined): string {
  return schema?.$ref?.split('/').pop() || ''
}

function responseLeafName(type: string, known: Set<string>): string | undefined {
  const names = [...type.matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0])
  return names.reverse().find((name) => known.has(name))
}

function findModel<T extends { name: string }>(models: T[], want: string): T | undefined {
  const normalized = normalizeName(want)
  return (
    models.find((model) => model.name === want) ??
    models.find((model) => normalizeName(model.name) === normalized)
  )
}

function compareFields(
  leftName: string,
  left: Iterable<string>,
  rightName: string,
  right: Iterable<string>,
  label: string,
): string[] {
  const fields = [...left]
  const other = [...right]
  const missing = fields.filter((field) => !other.some((candidate) => sameFieldName(field, candidate)))
  const extra = other.filter((field) => !fields.some((candidate) => sameFieldName(field, candidate)))
  const issues: string[] = []
  if (missing.length) {
    issues.push(
      `${label}：${leftName} 有、${rightName} 缺字段 ${missing.join('、')}` +
        `（${leftName}: ${fields.join(', ') || '∅'}；${rightName}: ${other.join(', ') || '∅'}）`,
    )
  }
  if (extra.length) {
    issues.push(
      `${label}：${rightName} 多出契约没有的字段 ${extra.join('、')}` +
        `（${leftName}: ${fields.join(', ') || '∅'}；${rightName}: ${other.join(', ') || '∅'}）`,
    )
  }
  return issues
}

function operationQueryNames(op: Operation): string[] {
  const params = Array.isArray(op.spec.parameters) ? (op.spec.parameters as Array<Record<string, unknown>>) : []
  return params
    .filter((param) => String(param.in ?? '') === 'query' && typeof param.name === 'string')
    .map((param) => String(param.name))
}

/**
 * 检查当前工作区实现与契约。
 *
 * scope=backend 时要求契约中所有 path 已由 Spring Controller 实现；
 * scope=frontend 时检查前端请求路径和查询参数；
 * scope=all 同时做上述检查并比较能一一对应上的 DTO / TS interface 字段。
 */
export function auditContractImplementation(
  workspace: string,
  contract: MachineContract,
  scope: Scope = 'all',
  filter: { paths?: string[] } = {},
): ContractAudit {
  const issues: string[] = []
  const wantedPaths = new Set(
    (filter.paths ?? []).map((path) => normalizePath(path)).filter(Boolean),
  )
  const allOperations = flattenOperations(contract)
  const operations = wantedPaths.size
    ? allOperations.filter((op) => wantedPaths.has(op.path))
    : allOperations
  const javaModels = parseJavaModels(workspace)
  const tsModels = parseTsModels(workspace)
  const javaEndpoints = parseJavaEndpoints(workspace)
  const tsCalls = parseTsCalls(workspace)
  const schemas = contract.components?.schemas ?? {}
  let checked = 0

  if (scope === 'backend' || scope === 'all') {
    for (const op of operations) {
      checked += 1
      const endpoint = javaEndpoints.find(
        (item) => item.path === op.path && item.method === op.method,
      )
      if (!endpoint) {
        issues.push(`后端缺少契约接口：${op.method.toUpperCase()} ${op.path}`)
        continue
      }
      const wantQuery = operationQueryNames(op)
      const missingQuery = wantQuery.filter((name) => !endpoint.query.includes(name))
      if (missingQuery.length) {
        issues.push(
          `${op.method.toUpperCase()} ${op.path} 查询参数不一致：契约有 ${missingQuery.join('、')}，后端未接收`,
        )
      }
      const body = operationBodySchema(op, contract)
      if (body?.name && body.name !== 'inline') {
        const model = findModel(javaModels, body.name)
        if (!model) {
          issues.push(`后端缺少请求模型 ${body.name}`)
        } else {
          issues.push(
            ...compareFields(
              body.name,
              schemaFields(body.schema).keys(),
              model.name,
              model.fields.map((field) => field.name),
              '请求字段',
            ),
          )
        }
      }
      const response = operationResponseSchema(op, contract)
      if (response?.name && response.name !== 'inline') {
        const model =
          findModel(javaModels, response.name) ??
          javaModels.find((candidate) => responseLeafName(endpoint.returnType, new Set([candidate.name])) === candidate.name)
        if (!model) {
          issues.push(`后端缺少响应模型 ${response.name}`)
        } else {
          issues.push(
            ...compareFields(
              response.name,
              schemaFields(response.schema).keys(),
              model.name,
              model.fields.map((field) => field.name),
              '响应字段',
            ),
          )
        }
      }
    }
  }

  if (scope === 'frontend' || scope === 'all') {
    const contractPaths = new Set(operations.map((op) => `${op.method} ${op.path}`))
    for (const call of tsCalls) {
      checked += 1
      const key = `${call.method} ${call.path}`
      if (!contractPaths.has(key)) {
        issues.push(`前端调用了契约中不存在的接口：${call.method.toUpperCase()} ${call.path}`)
        continue
      }
      const op = operations.find((item) => item.method === call.method && item.path === call.path)
      if (!op) continue
      const missingQuery = call.query.filter((name) => !operationQueryNames(op).includes(name))
      if (missingQuery.length) {
        issues.push(
          `${call.method.toUpperCase()} ${call.path} 前端多传查询参数 ${missingQuery.join('、')}，契约未定义`,
        )
      }
    }
  }

  if (scope === 'all' && javaEndpoints.length && tsCalls.length) {
    for (const call of tsCalls) {
      const endpoint = javaEndpoints.find((item) => item.path === call.path && item.method === call.method)
      if (!endpoint) continue
      const responseWant = call.responseType ?? ''
      const backendLeaf = responseLeafName(endpoint.returnType, new Set(javaModels.map((m) => m.name)))
      if (
        responseWant &&
        backendLeaf &&
        normalizeName(responseWant) !== normalizeName(backendLeaf)
      ) {
        issues.push(
          `${call.method.toUpperCase()} ${call.path} 响应类型不一致：前端 ${responseWant}，后端 ${backendLeaf}`,
        )
      }
      const backendBody = findModel(javaModels, endpoint.bodyType ?? '')
      const frontendBody = findModel(tsModels, call.requestType ?? '')
      if (backendBody && frontendBody) {
        issues.push(
          ...compareFields(
            call.requestType || frontendBody.name,
            frontendBody.fields.keys(),
            backendBody.name,
            backendBody.fields.map((field) => field.name),
            '请求字段',
          ),
        )
      }
      const backendResponse = findModel(javaModels, backendLeaf ?? '')
      const frontendResponse = findModel(tsModels, responseWant)
      if (backendResponse && frontendResponse) {
        issues.push(
          ...compareFields(
            frontendResponse.name,
            frontendResponse.fields.keys(),
            backendResponse.name,
            backendResponse.fields.map((field) => field.name),
            '响应字段',
          ),
        )
      }
    }
  }

  const unique = [...new Set(issues)]
  const detail = [
    `契约测试：${unique.length ? '未通过' : '通过'}（${checked} 项检查，${operations.length}/${allOperations.length} 个接口）`,
    ...unique.slice(0, 40),
  ].join('\n')
  return { ok: unique.length === 0, checked, issues: unique, detail }
}

/** 根据任务角色判断本次需要检查哪一侧。 */
export function scopeForTask(task: ContractTask): Scope {
  const text = [task.role, task.ask, ...(task.deliverable ?? [])].filter(Boolean).join(' ')
  const frontend = /前端|frontend|\bvue\b|\breact\b|\.vue\b/i.test(text)
  const backend = /后端|backend|java|spring|pom\.xml/i.test(text)
  if (frontend && !backend) return 'frontend'
  if (backend && !frontend) return 'backend'
  return 'all'
}

/** 人类可读的相对路径，便于任务提示词直接引用。 */
export function relativeContractPaths(workspace: string, files: string[]): string[] {
  return files.map((file) => relative(workspace, file).replace(/\\/g, '/'))
}
