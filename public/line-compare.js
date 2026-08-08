(() => {
  'use strict'

  const MAX_PER_SIDE = 500
  // 左右两侧分隔符：vs / VS / 对比 / 比较 / | / ｜
  const SIDE_SEPARATOR = /\s+(?:vs|VS|对比|比较)\s+|\s*[|｜]\s*/
  // 片段分隔符：逗号、空格、中文顿号/分号
  const TOKEN_SEPARATOR = /[,\s、；;]+/

  const input = document.getElementById('lineCompareInput')
  const button = document.getElementById('lineCompareBtn')

  // 提取某个行号片段（"1-5" / "1~5" / "3" 等）返回展开后的行号数组
  function expandToken(token, maxLine) {
    const trimmed = token.trim()
    if (!trimmed) return []
    // 范围分隔符：- ~ ～ 以及各种横线
    const rangeMatch = trimmed.match(/^(\d+)\s*(?:[-~～–—−]|－)+\s*(\d+)$/)
    let start, end
    if (rangeMatch) {
      start = parseInt(rangeMatch[1], 10)
      end = parseInt(rangeMatch[2], 10)
    } else if (/^\d+$/.test(trimmed)) {
      start = parseInt(trimmed, 10)
      end = start
    } else {
      throw new Error(`无法识别的行号：“${trimmed}”`)
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= 0) {
      throw new Error(`行号必须为正整数：“${trimmed}”`)
    }
    // 倒序范围自动交换起止行
    if (start > end) [start, end] = [end, start]
    if (end > maxLine) {
      throw new Error(`行号 ${end} 超出文件总行数 ${maxLine}`)
    }
    const out = []
    for (let i = start; i <= end; i++) out.push(i)
    return out
  }

  // 把一侧表达式解析成去重后的行号数组
  function parseSide(expr, maxLine) {
    const tokens = expr.split(TOKEN_SEPARATOR).filter(Boolean)
    if (tokens.length === 0) return []
    const numbers = []
    for (const token of tokens) {
      for (const n of expandToken(token, maxLine)) numbers.push(n)
    }
    // 去重并保持升序
    const unique = Array.from(new Set(numbers)).sort((a, b) => a - b)
    if (unique.length > MAX_PER_SIDE) {
      throw new Error(`单侧最多选择 ${MAX_PER_SIDE} 行，当前选择了 ${unique.length} 行`)
    }
    return unique
  }

  // 把用户输入拆成左右两侧行号
  function parseInput(raw, maxLine) {
    const text = (raw || '').trim()
    if (!text) throw new Error('请输入对比表达式，例如 12-20 vs 45-53')
    const parts = text.split(SIDE_SEPARATOR).map((s) => s.trim()).filter(Boolean)
    if (parts.length !== 2) {
      throw new Error('需要左右两侧，用 vs / 对比 / | 分隔，例如 12-20 vs 45-53')
    }
    return {
      left: parseSide(parts[0], maxLine),
      right: parseSide(parts[1], maxLine),
    }
  }

  // 行号数组转 { number, text } 数据
  function buildLines(numbers, lines) {
    return numbers.map((n) => ({ number: n, text: lines[n - 1] ?? '' }))
  }

  // 渲染单侧面板
  function renderPane(rows, container) {
    for (const { number, text, state } of rows) {
      const row = document.createElement('div')
      row.className = `line-compare-row ${state}`
      const num = document.createElement('span')
      num.className = 'line-compare-number'
      num.textContent = number == null ? '' : String(number)
      const content = document.createElement('span')
      content.className = 'line-compare-text'
      content.textContent = text
      row.append(num, content)
      container.appendChild(row)
    }
  }

  function closeDialog() {
    const backdrop = document.querySelector('.line-compare-backdrop')
    if (backdrop) backdrop.remove()
    document.body.classList.remove('line-compare-open')
    document.removeEventListener('keydown', onKeydown)
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeDialog()
    }
  }

  function showMessage(message, isError = false) {
    const backdrop = document.createElement('div')
    backdrop.className = 'line-compare-backdrop'
    const dialog = document.createElement('div')
    dialog.className = 'line-compare-dialog'
    const msg = document.createElement('div')
    msg.className = 'line-compare-message'
    if (isError) msg.classList.add('error')
    msg.textContent = message
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'line-compare-close'
    closeBtn.textContent = '关闭'
    closeBtn.addEventListener('click', closeDialog)
    dialog.append(msg, closeBtn)
    backdrop.appendChild(dialog)
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeDialog()
    })
    document.body.appendChild(backdrop)
    document.body.classList.add('line-compare-open')
    document.addEventListener('keydown', onKeydown)
    closeBtn.focus()
  }

  // 构造对比弹窗（DOM，不使用 innerHTML 注入用户文本）
  function showCompare(filePath, totalLines, left, right) {
    const maxLen = Math.max(left.length, right.length)
    let changedCount = 0
    const leftRows = []
    const rightRows = []
    for (let i = 0; i < maxLen; i++) {
      const l = left[i]
      const r = right[i]
      let state
      if (!l) {
        state = 'missing'
      } else if (!r) {
        state = 'missing'
      } else if (l.text === r.text) {
        state = 'same'
      } else {
        state = 'changed'
        changedCount++
      }
      leftRows.push({ number: l?.number ?? null, text: l?.text ?? '', state: l ? state : 'missing' })
      rightRows.push({ number: r?.number ?? null, text: r?.text ?? '', state: r ? state : 'missing' })
    }

    const backdrop = document.createElement('div')
    backdrop.className = 'line-compare-backdrop'
    const dialog = document.createElement('div')
    dialog.className = 'line-compare-dialog'

    const header = document.createElement('div')
    header.className = 'line-compare-header'
    const title = document.createElement('div')
    title.className = 'line-compare-title'
    title.textContent = filePath
    const meta = document.createElement('div')
    meta.className = 'line-compare-meta'
    meta.textContent = `共 ${totalLines} 行 · 差异 ${changedCount} 处`
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'line-compare-close'
    closeBtn.textContent = '关闭'
    closeBtn.setAttribute('aria-label', '关闭对比弹窗')
    closeBtn.addEventListener('click', closeDialog)
    header.append(title, meta, closeBtn)

    const grid = document.createElement('div')
    grid.className = 'line-compare-grid'
    const leftPane = document.createElement('div')
    leftPane.className = 'line-compare-pane'
    const leftHead = document.createElement('div')
    leftHead.className = 'line-compare-pane-head'
    leftHead.textContent = `左侧 · ${left.length} 行`
    const leftLines = document.createElement('div')
    leftLines.className = 'line-compare-lines'
    renderPane(leftRows, leftLines)
    leftPane.append(leftHead, leftLines)

    const rightPane = document.createElement('div')
    rightPane.className = 'line-compare-pane'
    const rightHead = document.createElement('div')
    rightHead.className = 'line-compare-pane-head'
    rightHead.textContent = `右侧 · ${right.length} 行`
    const rightLines = document.createElement('div')
    rightLines.className = 'line-compare-lines'
    renderPane(rightRows, rightLines)
    rightPane.append(rightHead, rightLines)

    grid.append(leftPane, rightPane)
    dialog.append(header, grid)
    backdrop.appendChild(dialog)
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeDialog()
    })

    // 移除已有弹窗，避免叠加
    document.querySelector('.line-compare-backdrop')?.remove()
    document.body.appendChild(backdrop)
    document.body.classList.add('line-compare-open')
    document.addEventListener('keydown', onKeydown)
    closeBtn.focus()
  }

  async function runCompare() {
    const raw = input?.value ?? ''
    const filePath = typeof window.mdshareCurrentPath === 'function'
      ? window.mdshareCurrentPath()
      : null

    if (!filePath) {
      showMessage('请先选择一个 Markdown 文件', true)
      return
    }

    try {
      const res = await fetch(`/static/${encodeURI(filePath)}`)
      if (res.status === 404) {
        showMessage('文件不存在，无法读取原文', true)
        return
      }
      if (res.status === 413) {
        showMessage('文件过大，超过限制，无法读取原文', true)
        return
      }
      if (!res.ok) {
        showMessage(`读取文件失败（${res.status}）`, true)
        return
      }
      const text = await res.text()
      const lines = text.split(/\r\n|\r|\n/)
      const { left, right } = parseInput(raw, lines.length)
      if (left.length === 0 && right.length === 0) {
        showMessage('没有解析到任何行号，请检查输入', true)
        return
      }
      showCompare(filePath, lines.length, buildLines(left, lines), buildLines(right, lines))
    } catch (err) {
      showMessage(err && err.message ? err.message : '对比失败', true)
    }
  }

  if (input && button) {
    button.addEventListener('click', runCompare)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        runCompare()
      }
    })
  }
})()
