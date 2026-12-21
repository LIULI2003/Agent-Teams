/**
 * 验证门（verify gate）：把"这个项目到底能不能构建/通过测试"变成一条可执行的判据。
 *
 * 为什么单独一个模块：
 *   · 以前验收命令散在 orchestrator（成员任务里跑）和 server（project_tasks 里跑），
 *     同一件事三份实现，GBK 解码、超时、环境性失败的判定各不相同。
 *   · 现在统一成：**探测命令 → 依次执行 → 分类失败原因**，
 *     调度器（每任务 verify_cmd）、收口门（全局 build && test）、项目任务都用这一套。
 *
 * ★ 关键判据：失败是"代码不对"还是"环境不让跑"
 *   实测：验收命令失败绝大多数是环境问题（沙箱 EPERM / 依赖没装 / 端口占用 /
 *   cmd 里根本没有 npm）。把它当"代码写错了"会让成员白改一遍，纯烧钱。
 *   所以执行结果里带 `missing`（命令不存在）和 `environmental`（权限/沙箱），
 *   上层据此决定"返工"还是"标记待复核、不阻断"。
 *
 * ★ 输出解码
 *   cmd.exe 在简体中文 Windows 上输出 GBK。直接 String(buffer) 会把中文解成乱码，
 *   而"不是内部或外部命令"这条判断恰恰依赖中文文本 —— 解码错了，
 *   环境问题就会被误判成代码问题。所以先按 GBK 解，替换符太多再退回 UTF-8。
 */

import { SKIP_DIRS } from '../core/ignoreDirs.ts'
import { spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isBuildCommand, workspaceFingerprint } from '../own/buildCache.ts'
// 杀进程树统一走 own/shell（执行器各自保留：verify 用 cmd，smoke 用 own/shell）
import { killTree } from '../own/shell.ts'

/** 一条要执行的验证命令（cwd 单独带，因为多模块项目要在子目录里跑） */
export interface VerifyStep {
  /** 在哪个目录执行 */
  cwd: string
  /** 命令本身（shell 语义，可用 && 串联） */
  cmd: string
  /** 给人看的标签，例如 "frontend · build" */
  label: string
}

export interface VerifyStepResult {
  cmd: string
  cwd: string
  label: string
  /** 进程退出码；起不来/超时记 1 */
  code: number
  ok: boolean
  /** 输出尾部（最多 40 行 / 6000 字符） */
  tail: string
  /** 命令根本没跑起来（不是内部或外部命令 / ENOENT） */
  missing: boolean
  /** 环境不让跑（沙箱 / 权限 / 端口占用），不能据此判断代码对错 */
  environmental: boolean
  /** 是否超时被杀 */
  timedOut: boolean
  elapsedMs: number
  /** 命中了未变化源码的构建结果缓存，没有再次启动构建进程。 */
  cached?: boolean
}

export interface VerifyReport {
  ok: boolean
  skipped: boolean
  reason: string
  commands: VerifyStepResult[]
  elapsedMs: number
  /** 所有命令都因为环境原因跑不起来 → 这次结果"无法判定" */
  unknown: boolean
}

const verifiedBuildCache = new Map<string, {
  at: number
  result: VerifyStepResult
}>()

function verifiedBuildCacheTtlMs(): number {
  const configured = Number(process.env.AT_BUILD_CACHE_TTL_MS)
  return Number.isFinite(configured)
    ? Math.max(1000, configured)
    : 30 * 60 * 1000
}

function verifiedBuildCacheKey(cwd: string, cmd: string): string {
  if (!isBuildCommand(cmd)) return ''
  return `${cwd}\0${cmd.replace(/\s+/g, ' ').trim()}\0${workspaceFingerprint(cwd)}`
}

/** 这些目录里的 package.json / pom.xml 不参与探测 */

/** 去掉 ANSI 颜色码：日志要进聊天，带控制符很难看 */
function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
}

/**
 * 把进程输出解成可读文本。
 *
 * ★ 先试 UTF-8，再退 GBK（顺序很重要，2026-11-13 实测踩过）：
 *   · 默认代码页是 65001 的环境（本机 pwsh / 部分企业策略）里，
 *     cmd 的 echo 输出是 UTF-8；先按 GBK 解会得到"鏋勫缓澶辫触"这种能显示但全错的乱码，
 *     而且 GBK 几乎不会产生替换符 —— 检测不出来，只能靠顺序避免。
 *   · 真正的 GBK 输出（默认 936 的 cmd）按 UTF-8 解会产出大量 U+FFFD，
 *     这时再退回 GBK 就能正确解出来。
 */
export function decodeProcessOutput(raw: Buffer): string {
  if (!raw.length) return ''
  for (const enc of ['utf-8', 'gbk']) {
    try {
      const s = new TextDecoder(enc).decode(raw)
      const bad = (s.match(/\uFFFD/g) || []).length
      if (bad === 0 || bad < s.length * 0.05) return stripAnsi(s)
    } catch {
      /* 试下一个 */
    }
  }
  return stripAnsi(raw.toString('utf8'))
}

/** 命令根本不存在 */
export function looksLikeMissingCommand(output: string): boolean {
  return /不是内部或外部命令|not recognized as an internal or external command|无法将.*项识别为 cmdlet|CommandNotFoundException|ENOENT|spawn .* ENOENT/i.test(
    String(output ?? ''),
  )
}

/** 环境不让跑（沙箱 / 权限 / 端口被占） */
export function looksEnvironmental(output: string): boolean {
  return /EPERM|EACCES|拒绝访问|没有权限|Access is denied|Permission denied|sandbox|沙箱|EADDRINUSE|address already in use|端口.*(占用|被占)/i.test(
    String(output ?? ''),
  )
}

function tailOf(s: string, maxLines = 40, maxChars = 6000): string {
  const lines = String(s ?? '')
    .split(/\r?\n/)
    .filter((x) => x.trim())
    .slice(-maxLines)
  const out = lines.join('\n')
  return out.length > maxChars ? out.slice(-maxChars) : out
}

/**
 * 杀掉一个进程**连同它的子进程树**（2026-11-22）。
 *
 * 为什么不能只 child.kill()：
 *   `npm run build` 实际是 cmd.exe → node → esbuild 三层；
 *   `mvn spring-boot:run` 是 cmd.exe → java。
 *   只 kill 最外层 shell，里面那层会**继续跑**：
 *     · 构建进程还在占 CPU、写文件 → 下一次验证读到半成品
 *     · 起服务类的（spring-boot:run）会一直占着 8080 → 下一次验证端口冲突 → 又失败
 *   实测表现就是"一次超时之后，后面每一步都超时"，看着像卡死。
 *
 * Windows 用 taskkill /T /F（递归杀树）；其它平台先温和再强杀。
 */


/**
 * 执行一条验证命令。
 *
 * ★ 为什么用"日志文件"而不是 pipe 收输出：
 *   ① 沙箱（DSH / 企业安全策略）会禁止子进程开命名管道，
 *      用 stdio:'pipe' 直接 spawn EPERM —— 验证门在受限环境里永远跑不起来。
 *   ② 构建日志动辄几万行，pipe 内存 + 截断逻辑都容易出问题；
 *      写文件后只读尾部，简单且不丢关键报错。
 *   ③ 跑崩了日志还在，用户/成员能自己去看完整输出。
 *
 * @param timeoutMs 单条命令上限（默认 10 分钟：装依赖 + 构建可能很慢）
 */
export function runVerifyCommand(cwd: string, cmd: string, timeoutMs = 10 * 60 * 1000): Promise<VerifyStepResult> {
  const label = cmd.length > 80 ? `${cmd.slice(0, 77)}…` : cmd
  return new Promise((resolve) => {
    const started = Date.now()

    // ★ 起服务类命令直接判「环境问题」，不浪费超时（2026-11-22）
    //
    //   `spring-boot:run` / `npm run dev` / `vite` 这类命令**不会自己结束**，
    //   跑它们只能等满超时（默认 5 分钟），而且等完之后 java/node 还在占端口
    //   （旧代码只 kill 最外层 shell，见 killTree 的注释）。
    //   实测一轮 4 个任务全写这种 verify，就是 20 分钟纯等待，界面看着就是卡死。
    //
    //   处理：不跑，直接返回 environmental=true（→ 上层判 verifyUnknown 而不是
    //   "代码错了"），并把正确做法写进 tail 交给成员/负责人看。
    const serverish =
      /spring-boot:run|\bnpm\s+run\s+dev\b|\bpnpm\s+(run\s+)?dev\b|\byarn\s+dev\b|\bnpm\s+start\b|\bnpx\s+vite\b|\bvite\s+(dev|serve)\b|\buvicorn\b|\bflask\s+run\b|artisan\s+serve|\brails\s+[sS]\b|next\s+dev|nodemon/i.test(
        cmd,
      )
    if (serverish) {
      resolve({
        cmd,
        cwd,
        label,
        code: -1,
        ok: false,
        tail:
          '这是一条「起服务」的命令，不会自己结束，所以没有执行。\n' +
          '要验证服务能不能起来、接口通不通，请用 run_smoke 工具（它会自己起服务、等端口、打探针、杀进程）。\n' +
          '验收命令只写「跑一次就退出」的：构建、单测、类型检查、lint、node --check 之类。',
        missing: false,
        environmental: true,
        timedOut: false,
        elapsedMs: Date.now() - started,
      })
      return
    }

    const cacheKey = verifiedBuildCacheKey(cwd, cmd)
    const cachedBuild = cacheKey ? verifiedBuildCache.get(cacheKey) : null
    if (cachedBuild && Date.now() - cachedBuild.at <= verifiedBuildCacheTtlMs()) {
      resolve({
        ...cachedBuild.result,
        elapsedMs: Date.now() - started,
        cached: true,
      })
      return
    }

    const logPath = join(
      tmpdir(),
      `at-verify-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.log`,
    )
    let killedByTimeout = false
    let settled = false
    let timer: NodeJS.Timeout | null = null

    const readTail = (): string => {
      try {
        const st = statSync(logPath)
        const size = st.size
        const start = Math.max(0, size - 400_000)
        const buf = readFileSync(logPath)
        return decodeProcessOutput(buf.subarray(start))
      } catch {
        return ''
      }
    }
    const cleanup = (): void => {
      try {
        rmSync(logPath, { force: true })
      } catch {
        /* 文件被占用：留着也就一点磁盘 */
      }
    }
    const finish = (code: number, extra = ''): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      const out = readTail() + extra
      const missing = looksLikeMissingCommand(out)
      const environmental = looksEnvironmental(out)
      const result: VerifyStepResult = {
        cmd,
        cwd,
        label,
        code,
        ok: code === 0 && !killedByTimeout,
        tail: tailOf(out),
        missing,
        environmental,
        timedOut: killedByTimeout,
        elapsedMs: Date.now() - started,
      }
      if (cacheKey && result.ok) {
        verifiedBuildCache.set(cacheKey, { at: Date.now(), result })
        if (verifiedBuildCache.size > 40) {
          const oldest = [...verifiedBuildCache.entries()]
            .sort((a, b) => a[1].at - b[1].at)
            .slice(0, 20)
          for (const [key] of oldest) verifiedBuildCache.delete(key)
        }
      }
      resolve(result)
      cleanup()
    }

    // 2026-11-22 结论：**这里保留自研 spawn（cmd），不要换成 own/shell**。
    //
    // 试过用 own/shell 统一执行器，但那个换到了 PowerShell，而 verify 的 cmd
    // 是成员/用户随手写的任意字符串 —— `node -e "console.log(1)"` 在 pwsh 的
    // -Command 里双引号会被解析掉，node 收到的参数变样直接报错。
    // cmd 的引号语义和 bash 更接近，成员写的命令多半是按 cmd/bash 写的。
    //
    // 所以分工是：
    //   · 逻辑统一的收益 < 引号语义回归的风险
    //   · 只把「杀进程树」合并到 own/shell（killTree），执行器各自保留
    let fd = -1
    let child: ReturnType<typeof spawn> | undefined

    try {
      fd = openSync(logPath, 'w')
      child = spawn(cmd, {
        cwd,
        shell: true,
        windowsHide: true,
        // stdout / stderr 都写同一个文件：反正只取尾部，顺序交错不影响判读
        stdio: ['ignore', fd, fd],
      })
      // 父进程不再需要这个句柄（子进程已继承）
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
      fd = -1
    } catch (e) {
      if (fd >= 0) {
        try {
          closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      settled = true
      resolve({
        cmd,
        cwd,
        label,
        code: 1,
        ok: false,
        tail: String((e as Error)?.message ?? e).slice(0, 500),
        missing: true,
        environmental: false,
        timedOut: false,
        elapsedMs: Date.now() - started,
      })
      cleanup()
      return
    }

    timer = setTimeout(() => {
      killedByTimeout = true
      killTree(child?.pid)
    }, timeoutMs)
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1))
    child.on('error', (e) => {
      if (settled) return
      // 起不来（EACCES / ENOENT）：把错误本身当输出，交给分类器判断
      finish(1, `\n${String((e as Error)?.message ?? e)}`)
    })
  })
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    // package.json 可能带 BOM（实测踩过）
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
  } catch {
    return null
  }
}

function npmStepsIn(dir: string, tag: string): VerifyStep[] {
  const pkg = readJson(join(dir, 'package.json'))
  if (!pkg) return []
  const scripts = (pkg.scripts ?? {}) as Record<string, string>
  const steps: VerifyStep[] = []
  if (typeof scripts.build === 'string' && scripts.build.trim()) {
    steps.push({ cwd: dir, cmd: 'npm run build', label: `${tag}build` })
  }
  if (typeof scripts.test === 'string' && scripts.test.trim() && !/no test specified/i.test(scripts.test)) {
    steps.push({ cwd: dir, cmd: 'npm test --silent', label: `${tag}test` })
  }
  // 没有 build 脚本但有 tsconfig：至少做一次类型检查，别让"写完了但编译不过"混过去
  if (!steps.length && existsSync(join(dir, 'tsconfig.json')) && existsSync(join(dir, 'node_modules', 'typescript'))) {
    steps.push({ cwd: dir, cmd: 'npx --no-install tsc --noEmit', label: `${tag}tsc` })
  }
  return steps
}

function mavenStepsIn(dir: string, tag: string): VerifyStep[] {
  if (!existsSync(join(dir, 'pom.xml'))) return []
  const steps: VerifyStep[] = [
    { cwd: dir, cmd: 'mvn -q -DskipTests package', label: `${tag}build` },
  ]
  const hasTests = existsSync(join(dir, 'src', 'test', 'java'))
  if (hasTests) steps.push({ cwd: dir, cmd: 'mvn -q test', label: `${tag}test` })
  return steps
}

/** 工作区第一层子目录（只用于发现多模块项目，不递归） */
function moduleDirs(workspace: string): string[] {
  const out: string[] = []
  try {
    const entries = readdirSync(workspace, { withFileTypes: true })
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (SKIP_DIRS.has(e.name)) continue
      if (e.name.startsWith('.')) continue
      out.push(join(workspace, e.name))
      if (out.length >= 12) break
    }
  } catch {
    /* ignore */
  }
  return out
}

/**
 * 探测一个工作区该跑哪些验证命令。
 *
 * 顺序：显式命令（设置/环境变量）→ 根目录 build/test → 子模块 build/test。
 * 规则是"先 build 再 test"：build 挂了还跑 test 只是浪费时间。
 *
 * @param explicit 用户/设置里写死的一条命令（可为空）
 */
export function detectVerifySteps(workspace: string, explicit?: string): VerifyStep[] {
  const steps: VerifyStep[] = []
  const push = (s: VerifyStep): void => {
    if (steps.some((x) => x.cwd === s.cwd && x.cmd === s.cmd)) return
    if (steps.length >= 8) return
    steps.push(s)
  }

  const explicitCmd = String(explicit ?? '').trim() || String(process.env.AT_VERIFY_CMD ?? '').trim()
  if (explicitCmd) {
    // 允许一次写多条：换行或 " ; " 分隔
    for (const one of explicitCmd.split(/\r?\n|;\s*/).map((x) => x.trim()).filter(Boolean)) {
      push({ cwd: workspace, cmd: one, label: one.length > 40 ? `${one.slice(0, 37)}…` : one })
    }
    return steps
  }

  for (const s of npmStepsIn(workspace, '')) push(s)
  for (const s of mavenStepsIn(workspace, '')) push(s)
  if (steps.length) {
    // 根目录已经有构建脚本，但仍可能是前后端分离仓库（frontend/ + backend/）
    for (const dir of moduleDirs(workspace)) {
      if (!existsSync(join(dir, 'package.json')) && !existsSync(join(dir, 'pom.xml'))) continue
      const tag = `${dir.split(/[\\/]/).pop()} · `
      for (const s of npmStepsIn(dir, tag)) push(s)
      for (const s of mavenStepsIn(dir, tag)) push(s)
    }
    return steps
  }
  for (const dir of moduleDirs(workspace)) {
    const tag = `${dir.split(/[\\/]/).pop()} · `
    for (const s of npmStepsIn(dir, tag)) push(s)
    for (const s of mavenStepsIn(dir, tag)) push(s)
  }
  return steps
}

/**
 * 跑一个工作区的验证门。
 *
 * ★ 一条命令失败就停：build 都没过，后面的 test 结果没有意义。
 * ★ 全部因环境原因跑不起来 → unknown=true（"验不了"，不是"不对"）。
 */
export async function verifyWorkspace(
  workspace: string,
  opts?: { explicit?: string; timeoutMs?: number; signal?: () => boolean },
): Promise<VerifyReport> {
  const started = Date.now()
  let steps: VerifyStep[] = []
  try {
    if (!workspace || !existsSync(workspace)) {
      return {
        ok: false,
        skipped: true,
        reason: `工作区不存在：${workspace}`,
        commands: [],
        elapsedMs: 0,
        unknown: true,
      }
    }
    steps = detectVerifySteps(workspace, opts?.explicit)
  } catch (e) {
    return {
      ok: false,
      skipped: true,
      reason: `探测验证命令失败：${String((e as Error)?.message ?? e).slice(0, 200)}`,
      commands: [],
      elapsedMs: Date.now() - started,
      unknown: true,
    }
  }
  if (!steps.length) {
    return {
      ok: true,
      skipped: true,
      reason: '没找到可执行的构建/测试命令（没有 package.json 的 build/test，也没有 pom.xml）',
      commands: [],
      elapsedMs: Date.now() - started,
      unknown: false,
    }
  }

  const commands: VerifyStepResult[] = []
  for (const step of steps) {
    if (opts?.signal?.()) break
    const r = await runVerifyCommand(step.cwd, step.cmd, opts?.timeoutMs ?? 10 * 60 * 1000)
    commands.push({ ...r, label: step.label })
    if (!r.ok) break
  }
  const ok = commands.length > 0 && commands.every((x) => x.ok)
  const unknown = commands.length > 0 && commands.every((x) => x.missing || x.environmental)
  return {
    ok,
    skipped: false,
    reason: ok
      ? '构建/测试通过'
      : commands.find((x) => !x.ok)?.missing
        ? '验证命令不存在（依赖或工具链没装）'
        : commands.find((x) => !x.ok)?.environmental
          ? '验证命令被环境拦截（权限/沙箱/端口）'
          : '构建或测试未通过',
    commands,
    elapsedMs: Date.now() - started,
    unknown,
  }
}

/** 把验证结果压成一段给人看的摘要（进聊天 / 收口提示词） */
export function formatVerifyReport(report: VerifyReport, maxCommands = 4): string {
  if (report.skipped) return `验证门跳过：${report.reason}`
  const head = report.ok
    ? `验证门通过（${report.commands.length} 条命令，${Math.round(report.elapsedMs / 1000)}s）`
    : `验证门未通过：${report.reason}`
  const lines = [head]
  for (const c of report.commands.slice(0, maxCommands)) {
    lines.push(`$ ${c.cmd}  → exit ${c.code}${c.timedOut ? '（超时）' : ''}${c.missing ? '（命令不存在）' : ''}`)
    if (!c.ok && c.tail) lines.push(c.tail.slice(-1200))
  }
  return lines.join('\n')
}
