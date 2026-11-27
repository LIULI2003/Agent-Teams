#!/usr/bin/env node
/**
 * 便携 Electron UI 冒烟：通过 CDP 连接真实窗口，点击「会话 / 工作区」页签并断言切换。
 *
 * 前置：
 *   1. node scripts/sync-portable-ui.mjs   （不要把整个 electron/ui 目录嵌套复制）
 *   2. start.cmd 启动应用，并额外传 --remote-debugging-port=9222
 * 用法：
 *   node scripts/e2e-portable-ui.mjs --cdp=9222
 *
 * 这不是 Playwright：直接走 Chrome DevTools Protocol，验证的是实际 Electron 页面。
 */
const args = process.argv.slice(2)
const cdp = Number(args.find((a) => a.startsWith('--cdp='))?.slice(6) || 9222)
const expectedTitle = 'Agent Teams'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await fetch(`http://127.0.0.1:${cdp}/json/list`).then((r) => r.json())
const page = targets.find((t) => t.type === 'page' && String(t.title || '').includes(expectedTitle))
if (!page) {
  console.error('找不到 Agent Teams 页面；请确认已用 --remote-debugging-port 启动')
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})
let seq = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(String(ev.data))
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
})
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evalJs = async (expression) => {
  const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}

await call('Runtime.enable')
const title = await evalJs('document.title')
if (!String(title).includes(expectedTitle)) {
  console.error('页面标题不对：', title)
  process.exit(1)
}

const click = async (text) =>
  evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === ${JSON.stringify(text)});
    if (!b) return false;
    b.click();
    return true;
  })()`)

const failures = []
if (!(await click('会话'))) failures.push('找不到「会话」按钮')
await sleep(400)
const chatActive = await evalJs(`!!document.querySelector('button.on') && document.body.innerText.includes('会话')`)
if (!chatActive) failures.push('点击「会话」后没有切换')
if (!(await click('工作区'))) failures.push('找不到「工作区」按钮')
await sleep(400)
const wsActive = await evalJs(`document.body.innerText.includes('工作区')`)
if (!wsActive) failures.push('点击「工作区」后没有切换')
// 2026-11-26：标题栏不再有「文件」入口；从工作区菜单的「打开文件」进入
const fileEntry = await evalJs(`(() => {
  if (document.querySelector('.fws')) return 'already';
  const chip = document.querySelector('.ws-tabchip');
  if (!chip) return 'missing';
  chip.click();
  return 'menu';
})()`)
if (fileEntry === 'missing') failures.push('找不到工作区菜单入口（.ws-tabchip）')
else if (fileEntry === 'menu') {
  await sleep(300)
  const clicked = await evalJs(`(() => {
    const b = [...document.querySelectorAll('.ws-act')].find((x) => x.innerText.trim() === '打开文件');
    if (!b) return false;
    b.click();
    return true;
  })()`)
  if (!clicked) failures.push('工作区菜单里找不到「打开文件」')
}
await sleep(500)
const fileOpen = await evalJs(`!!document.querySelector('.fws') && document.body.innerText.includes('打开文件')`)
if (!fileOpen) failures.push('点击「文件」后文件面板没有出现')
const fileClicked = await evalJs(`(() => {
  const f = [...document.querySelectorAll('.fws-tree-row, .fws-hit')].find((x) => !x.classList.contains('dir'));
  if (!f) return false;
  f.click();
  return true;
})()`)
await sleep(700)
if (fileClicked) {
  const codeOpen = await evalJs(`!!document.querySelector('.fws-diff, .fws-editor .code-pre, .fws-editor .code-scroll-wrap')`)
  if (!codeOpen) failures.push('点击文件后文件工作台内容没有出现')
}
if (!(await click('团队'))) failures.push('找不到「团队」按钮')
await sleep(500)
const teamOpen = await evalJs(`document.body.innerText.includes('任务') || document.body.innerText.includes('团队')`)
if (!teamOpen) failures.push('点击「团队」后看板没有出现')

let runPanelOpened = false
// 选一个有账本的工作团队，再点显式的「运行」按钮
await evalJs(`document.querySelectorAll('.dlg-mask').forEach((x) => x.remove())`)
const teamSelected = await evalJs(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith('us'));
  if (!b) return false;
  b.click();
  return true;
})()`)
await sleep(700)
if (teamSelected) {
  await evalJs(`document.querySelectorAll('.dlg-mask').forEach((x) => x.remove())`)
  const runClicked = await click('运行')
  if (runClicked) {
    await sleep(500)
    runPanelOpened = await evalJs(`!!document.querySelector('.run-panel')`)
    if (!runPanelOpened) failures.push('点击「运行」后没有出现运行面板')
    if (runPanelOpened) {
      const hasPlanReview = await evalJs(`!!document.querySelector('.run-plan-review')`)
      if (hasPlanReview) {
        const rejected = await click('继续规划')
        await sleep(500)
        const stillThere = await evalJs(`!!document.querySelector('.run-plan-review')`)
        if (!rejected) failures.push('找不到「继续规划」按钮')
        else if (stillThere) failures.push('拒绝计划评审后卡片没有消失')
      }
      const agentCount = await evalJs(`document.querySelectorAll('.run-agent-card').length`)
      if (agentCount < 2) failures.push(`运行面板 Agent 卡数量不足：${agentCount}`)
      else {
        const agentClicked = await evalJs(`(() => {
          const c = document.querySelector('.run-agent-card');
          if (!c) return false;
          c.click();
          return true;
        })()`)
        await sleep(300)
        if (!agentClicked) failures.push('找不到运行面板 Agent 卡')
        else {
          const filtered = await evalJs(`!!document.querySelector('.run-agent-card.on') && document.querySelectorAll('.run-task').length === 1`)
          if (!filtered) failures.push('点击 Agent 卡后任务没有按成员过滤')
          await click('全部成员')
        }
      }
      const retried = await click('重试')
      if (retried) {
        await sleep(400)
        const fatal = await evalJs(`document.body.innerText.includes('界面出错了')`)
        if (fatal) failures.push('点击运行面板「重试」后界面崩溃')
      }
      const hasEvents = await evalJs(`document.querySelectorAll('.run-event').length > 0`)
      if (hasEvents) {
        const replayClicked = await click('回放')
        await sleep(600)
        const replayOn = await evalJs(`!!document.querySelector('.run-event.on')`)
        if (!replayClicked) failures.push('找不到「回放」按钮')
        else if (!replayOn) failures.push('点击「回放」后没有高亮事件')
        if (replayClicked) {
          const paused = await click('暂停回放')
          if (!paused) failures.push('找不到「暂停回放」按钮')
          const rangeMoved = await evalJs(`(() => {
            const r = document.querySelector('.run-replay-range');
            if (!r) return false;
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            set.call(r, '0');
            r.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          })()`)
          if (rangeMoved) {
            await sleep(300)
            const rangeOn = await evalJs(`document.querySelectorAll('.run-event.on').length === 1`)
            if (!rangeOn) failures.push('拖动回放进度条后没有高亮单个事件')
          }
          const resumed = await click('继续回放')
          if (!resumed) failures.push('找不到「继续回放」按钮')
        }
        await click('退出回放')
        await sleep(200)
      }
    }
    await click('✕')
    await sleep(300)
  }
}

const autoClicked = await click('自动')
await sleep(500)
if (autoClicked) {
  const runClicked = await click('运行面板')
  await sleep(500)
  if (!runClicked) failures.push('找不到「运行面板」按钮')
  else {
    runPanelOpened = await evalJs(`!!document.querySelector('.run-panel')`)
    if (!runPanelOpened) failures.push('点击「运行面板」后没有出现运行面板')
    await click('✕')
    await sleep(300)
  }
  await click('自动')
  await sleep(300)
}

// 任务图节点 → 工单证据弹窗
const nodeClicked = await evalJs(`(() => {
  const n = document.querySelector('.tg-node');
  if (!n) return false;
  n.click();
  return true;
})()`)
await sleep(500)
if (nodeClicked) {
  const ticketOpen = await evalJs(`!!document.querySelector('.tk-card')`)
  if (!ticketOpen) failures.push('点击任务图节点后没有打开工单证据')
  else {
    await click('✕')
    await sleep(200)
  }
}

// 任务图折叠 / 展开
const foldClicked = await click('按成员折叠')
if (foldClicked) {
  await sleep(400)
  const folded = await evalJs(`document.body.innerText.includes('展开大图')`)
  if (!folded) failures.push('点击「按成员折叠」后没有汇总卡')
  const expanded = await click('展开大图')
  if (!expanded) failures.push('折叠后找不到「展开大图」')
}

const phaseFoldClicked = await click('按阶段折叠')
if (phaseFoldClicked) {
  await sleep(400)
  const folded = await evalJs(`document.body.innerText.includes('展开大图')`)
  if (!folded) failures.push('点击「按阶段折叠」后没有汇总卡')
  const expanded = await click('展开大图')
  if (!expanded) failures.push('阶段折叠后找不到「展开大图」')
}

// 布局连线 → 应用为依赖
const connectClicked = await click('布局连线')
if (connectClicked) {
  const linked = await evalJs(`(() => {
    const nodes = [...document.querySelectorAll('.tg-node')];
    if (nodes.length < 2) return false;
    nodes[0].click();
    nodes[1].click();
    return true;
  })()`)
  if (!linked) failures.push('任务图节点不足，无法测试布局连线')
  else {
    await sleep(300)
    const applied = await click('应用为依赖')
    if (!applied) failures.push('连线后找不到「应用为依赖」')
    else {
      await sleep(700)
      const depOk = await evalJs(`document.body.innerText.includes('已写入') || document.body.innerText.includes('依赖')`)
      if (!depOk) failures.push('应用为依赖后没有反馈')
    }
  }
  await click('结束连线')
  await sleep(200)
}

// 任务图节点拖动
const dragInfo = await evalJs(`(() => {
  const n = document.querySelector('.tg-node');
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: n.style.left };
})()`)
if (dragInfo) {
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragInfo.x, y: dragInfo.y, button: 'left', clickCount: 1 })
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.x + 60, y: dragInfo.y + 30, button: 'left' })
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragInfo.x + 60, y: dragInfo.y + 30, button: 'left' })
  await sleep(500)
  const dragMoved = await evalJs(`(() => {
    const n = document.querySelector('.tg-node');
    return !!n && n.style.left !== ${JSON.stringify(dragInfo.left)};
  })()`)
  if (!dragMoved) failures.push('拖动任务图节点后位置没有变化')
  const layoutSaved = await evalJs(`(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('at.tg.pos.'));
    return !!k && String(localStorage.getItem(k) || '').length > 2;
  })()`)
  if (!layoutSaved) failures.push('拖动后布局没有写入 localStorage')
  const undoClicked = await click('撤销')
  if (!undoClicked) failures.push('拖动后找不到「撤销」')
  else {
    await sleep(400)
    const undone = await evalJs(`(() => {
      const n = document.querySelector('.tg-node');
      return !!n && n.style.left === ${JSON.stringify(dragInfo.left)};
    })()`)
    if (!undone) failures.push('撤销后节点位置没有恢复')
  }

  // 刷新后布局恢复：再拖一次，记录位置，reload 后检查
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragInfo.x, y: dragInfo.y, button: 'left', clickCount: 1 })
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.x + 80, y: dragInfo.y + 30, button: 'left' })
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragInfo.x + 80, y: dragInfo.y + 30, button: 'left' })
  await sleep(500)
  const leftAfterDrag = await evalJs(`document.querySelector('.tg-node')?.style.left || ''`)
  await call('Page.reload')
  await sleep(3000)
  await evalJs(`document.querySelectorAll('.dlg-mask').forEach((x) => x.remove())`)
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith('us'));
    if (b) b.click();
    return true;
  })()`)
  await sleep(700)
  await click('团队')
  await sleep(700)
  const layoutRestored = await evalJs(`document.querySelector('.tg-node')?.style.left || ''`)
  if (leftAfterDrag && layoutRestored !== leftAfterDrag) {
    failures.push(`刷新后布局没有恢复：${leftAfterDrag} -> ${layoutRestored}`)
  }
}

ws.close()
if (failures.length) {
  console.error('便携 UI 冒烟失败：')
  for (const f of failures) console.error(' -', f)
  process.exit(1)
}
console.log('便携 Electron UI 冒烟通过：会话 ↔ 工作区 切换正常，运行面板=' + (runPanelOpened ? '已打开' : '未触发'))
