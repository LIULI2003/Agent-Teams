/**
 * 将任务依赖和交接事件合并成成员之间的协作边。
 *
 * 负责人 → 成员只是派发关系，不应代替 GLM → Qwen → 测试 → 集成
 * 这类真实的交付路径。
 */
export function buildCollaborationEdges(tasks, handoffs = []) {
  const byId = new Map()
  for (const task of tasks || []) {
    const id = String(task?.id || '')
    if (id) byId.set(id, task)
  }

  const edges = new Map()
  const add = (from, to, kind, task = null, fails = 0) => {
    const a = String(from || '').trim()
    const b = String(to || '').trim()
    if (!a || !b || a === b) return
    const key = `${a}\u0000${b}`
    if (!edges.has(key)) {
      edges.set(key, {
        from: a,
        to: b,
        count: 0,
        delivery: 0,
        review: 0,
        handoff: 0,
        fails: 0,
        tasks: [],
      })
    }
    const edge = edges.get(key)
    edge.count += 1
    edge[kind] = (edge[kind] || 0) + 1
    edge.fails += Number(fails) || 0
    if (task) {
      const id = String(task.id || '')
      if (id && !edge.tasks.some((x) => x.id === id)) {
        edge.tasks.push({ id, title: String(task.task || task.title || id), done: Boolean(task.done) })
      }
    }
  }

  for (const task of tasks || []) {
    const to = String(task?.who || '').trim()
    if (!to) continue
    for (const dep of Array.isArray(task.deps) ? task.deps : []) {
      const upstream = byId.get(String(dep))
      const from = String(upstream?.who || '').trim()
      if (!from || from === to) continue
      add(from, to, task.phase === 'test' ? 'review' : 'delivery', task)
    }
  }

  for (const handoff of handoffs || []) {
    const fails = Number(handoff?.fails) || 0
    const times = Math.max(1, Number(handoff?.count) || 1)
    for (let i = 0; i < times; i += 1) {
      add(handoff?.from, handoff?.to, 'handoff', null, i < fails ? 1 : 0)
    }
  }

  return [...edges.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.from.localeCompare(b.from, 'zh-CN') ||
      a.to.localeCompare(b.to, 'zh-CN'),
  )
}

/**
 * 每个真实交互一条边（不按 from→to 聚合）。
 * 同一个方向发生两次依赖/交接时，图上应出现两条线。
 */
export function buildCollaborationInteractions(tasks, handoffs = []) {
  const byId = new Map()
  for (const task of tasks || []) {
    const id = String(task?.id || '')
    if (id) byId.set(id, task)
  }
  const out = []
  const push = (from, to, kind, task = null, fails = 0) => {
    const a = String(from || '').trim()
    const b = String(to || '').trim()
    if (!a || !b || a === b) return
    out.push({
      key: `${kind}:${a}->${b}:${out.length}`,
      from: a,
      to: b,
      kind,
      task: task ? String(task.task || task.title || task.id || '') : '',
      taskId: task ? String(task.id || '') : '',
      done: Boolean(task?.done),
      fails: Number(fails) || 0,
    })
  }

  for (const task of tasks || []) {
    const to = String(task?.who || '').trim()
    if (!to) continue
    for (const dep of Array.isArray(task.deps) ? task.deps : []) {
      const upstream = byId.get(String(dep))
      const from = String(upstream?.who || '').trim()
      if (!from) continue
      push(from, to, task.phase === 'test' ? 'review' : 'delivery', task)
    }
  }
  for (const handoff of handoffs || []) {
    const times = Math.max(1, Number(handoff?.count) || 1)
    const fails = Number(handoff?.fails) || 0
    for (let i = 0; i < times; i += 1) {
      push(handoff?.from, handoff?.to, 'handoff', null, i < fails ? 1 : 0)
    }
  }
  return out
}

/** 把成员分散到容器四周；坐标使用 0–100 的相对空间。 */
export function layoutCollaborationNodes(names) {
  const list = [...new Set((names || []).map((x) => String(x || '').trim()).filter(Boolean))]
  const positions = new Map()
  if (list.length === 1) {
    positions.set(list[0], { x: 50, y: 50 })
    return positions
  }
  list.forEach((name, index) => {
    const angle = (-90 + (360 * index) / list.length) * (Math.PI / 180)
    positions.set(name, {
      x: 50 + Math.cos(angle) * 37,
      y: 50 + Math.sin(angle) * 35,
    })
  })
  return positions
}

export function interactionLabel(kind) {
  if (kind === 'review') return '审查'
  if (kind === 'handoff') return '交接'
  return '交付'
}

export function collaborationKindLabel(edge) {
  const parts = []
  if (edge.review) parts.push(`审查 ${edge.review}`)
  if (edge.delivery) parts.push(`交付 ${edge.delivery}`)
  if (edge.handoff) parts.push(`交接 ${edge.handoff}`)
  return parts.join(' · ') || '协作'
}
