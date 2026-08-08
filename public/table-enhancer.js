(() => {
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  })

  function getText(cell) {
    return cell.textContent.replace(/\s+/g, ' ').trim()
  }

  function parseNumber(value) {
    const normalized = value.replace(/,/g, '').trim()
    if (!/^-?\d+(?:\.\d+)?%?$/.test(normalized)) return null
    return Number(normalized.replace(/%$/, ''))
  }

  function compareValues(left, right) {
    const leftNumber = parseNumber(left)
    const rightNumber = parseNumber(right)
    if (leftNumber !== null && rightNumber !== null) {
      return leftNumber - rightNumber
    }
    return collator.compare(left, right)
  }

  function matchesFilter(value, filter) {
    const query = filter.trim()
    if (!query) return true

    const regexMatch = query.match(/^\/(.+)\/([dgimsuvy]*)$/)
    if (regexMatch) {
      try {
        return new RegExp(regexMatch[1], regexMatch[2]).test(value)
      } catch {
        return false
      }
    }

    const rangeMatch = query.match(/^\s*(-?\d+(?:\.\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?)\s*$/)
    if (rangeMatch) {
      const number = parseNumber(value)
      if (number === null) return false
      const start = Number(rangeMatch[1])
      const end = Number(rangeMatch[2])
      return number >= Math.min(start, end) && number <= Math.max(start, end)
    }

    const comparisonMatch = query.match(/^(<=|>=|!=|=|<|>)\s*(.+)$/)
    if (comparisonMatch) {
      const operator = comparisonMatch[1]
      const expected = comparisonMatch[2].trim()
      const valueNumber = parseNumber(value)
      const expectedNumber = parseNumber(expected)
      const compared = valueNumber !== null && expectedNumber !== null
        ? valueNumber - expectedNumber
        : collator.compare(value, expected)

      if (operator === '<') return compared < 0
      if (operator === '<=') return compared <= 0
      if (operator === '>') return compared > 0
      if (operator === '>=') return compared >= 0
      if (operator === '=') return compared === 0
      return compared !== 0
    }

    return value.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  }

  function createButton(label, className, title) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = className
    button.textContent = label
    button.title = title
    return button
  }

  // 文案集中管理（特殊符号用 Unicode escape 避免编码问题）
  const text = {
    image: '图片',
    imageTitle: '导出表格为图片并分享 / 复制 / 下载',
    sortTitle: '排序；按住 Shift 可组合多列排序',
    generating: '生成...',
    shared: '已分享',
    copied: '已复制',
    downloaded: '已下载',
    failed: '生成失败',
  }

  // ===== 图片分享相关函数 =====

  function cssValue(name, fallback) {
    try {
      const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      return value || fallback
    } catch {
      return fallback
    }
  }

  function isVisibleCell(cell) {
    if (cell.style.display === 'none') return false
    try {
      if (getComputedStyle(cell).display === 'none') return false
    } catch {}
    return true
  }

  // 收集当前可见行（跳过 hidden / 筛选行 / display:none）与可见 cell
  function collectImageRows(table) {
    const rows = []
    for (const row of table.rows) {
      if (row.hidden === true) continue
      if (row.classList.contains('md-table-filter-row')) continue
      try {
        if (getComputedStyle(row).display === 'none') continue
      } catch {}
      const cells = Array.from(row.cells).filter(isVisibleCell)
      if (cells.length === 0) continue
      rows.push({
        cells: cells.map((cell) => ({
          text: getText(cell),
          header: cell.tagName === 'TH' || row.parentElement?.tagName === 'THEAD',
          isIndex: cell.classList.contains('md-table-row-index'),
        })),
      })
    }
    return rows
  }

  // 按字符宽度换行，返回多行文本数组
  function wrapText(ctx, value, width) {
    const str = value == null ? '' : String(value)
    if (!str) return ['']
    if (ctx.measureText(str).width <= width) return [str]
    const lines = []
    let current = ''
    for (const ch of str) {
      const candidate = current + ch
      if (ctx.measureText(candidate).width > width && current) {
        lines.push(current)
        current = ch
      } else {
        current = candidate
      }
    }
    if (current) lines.push(current)
    return lines
  }

  function makeTableCanvas(table) {
    const rows = collectImageRows(table)
    if (rows.length === 0) return document.createElement('canvas')

    const measure = document.createElement('canvas').getContext('2d')
    measure.font = '14px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif'

    const fontFamily = '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace'
    const fontSize = 14
    const headerFontSize = 14
    const paddingX = 12
    const paddingY = 8
    const minWidth = 56
    const maxWidth = 360
    const rowHeight = fontSize + paddingY * 2

    const columnCount = Math.max(...rows.map((r) => r.cells.length))
    const wrapped = rows.map((r) => {
      const cells = []
      for (let c = 0; c < columnCount; c++) {
        const cell = r.cells[c]
        const content = cell ? cell.text : ''
        measure.font = cell && cell.header ? `700 ${headerFontSize}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif` : `${fontSize}px ${cell && cell.isIndex ? fontFamily : '-apple-system, "Segoe UI", Helvetica, Arial, sans-serif'}`
        cells.push({ ...cell, lines: wrapText(measure, content, maxWidth - paddingX * 2) })
      }
      return { cells }
    })

    // 计算每列宽度
    const colWidths = new Array(columnCount).fill(minWidth)
    for (const r of wrapped) {
      for (let c = 0; c < columnCount; c++) {
        const cell = r.cells[c]
        if (!cell) continue
        measure.font = cell.header ? `700 ${headerFontSize}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif` : `${fontSize}px ${cell.isIndex ? fontFamily : '-apple-system, "Segoe UI", Helvetica, Arial, sans-serif'}`
        const widest = Math.max(...cell.lines.map((line) => measure.measureText(line).width))
        const need = Math.min(maxWidth, Math.max(minWidth, widest + paddingX * 2))
        if (need > colWidths[c]) colWidths[c] = need
      }
    }

    const totalWidth = colWidths.reduce((a, b) => a + b, 0)

    // 计算每行高度（行内最大文本行数）
    const rowHeights = wrapped.map((r) => {
      const maxLines = Math.max(1, ...r.cells.map((c) => (c ? c.lines.length : 1)))
      return maxLines * (fontSize + 4) + paddingY * 2
    })
    const totalHeight = rowHeights.reduce((a, b) => a + b, 0)

    // 高 DPI，限制 scale 与像素面积
    let scale = Math.min(2, window.devicePixelRatio || 1)
    const maxPixels = 16000000
    while (scale > 1 && totalWidth * totalHeight * scale * scale > maxPixels) {
      scale -= 0.25
      if (scale < 1) scale = 1
    }

    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(totalWidth * scale)
    canvas.height = Math.ceil(totalHeight * scale)
    const ctx = canvas.getContext('2d')
    ctx.scale(scale, scale)

    const bg = cssValue('--bg', '#ffffff')
    const bgSecondary = cssValue('--bg-secondary', '#f5f5f5')
    const tableRowIndex = cssValue('--table-row-index', '#f8f9fb')
    const borderColor = cssValue('--border', '#e0e0e0')
    const textColor = cssValue('--text', '#1a1a1a')
    const textSecondary = cssValue('--text-secondary', '#666666')

    ctx.fillStyle = bg
    ctx.fillRect(0, 0, totalWidth, totalHeight)

    // 绘制每行每 cell
    let y = 0
    for (let ri = 0; ri < wrapped.length; ri++) {
      const r = wrapped[ri]
      const rowHeight = rowHeights[ri]
      let x = 0
      for (let c = 0; c < columnCount; c++) {
        const cell = r.cells[c]
        const colWidth = colWidths[c]
        const isHeader = cell && cell.header

        // 背景
        if (isHeader) {
          ctx.fillStyle = bgSecondary
          ctx.fillRect(x, y, colWidth, rowHeight)
        } else if (cell && cell.isIndex) {
          ctx.fillStyle = tableRowIndex
          ctx.fillRect(x, y, colWidth, rowHeight)
        } else if (ri % 2 === 0) {
          ctx.fillStyle = bgSecondary
          ctx.fillRect(x, y, colWidth, rowHeight)
        }

        // 文本
        if (cell) {
          ctx.fillStyle = isHeader ? textSecondary : textColor
          ctx.font = isHeader
            ? `700 ${headerFontSize}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`
            : `${fontSize}px ${cell.isIndex ? fontFamily : '-apple-system, "Segoe UI", Helvetica, Arial, sans-serif'}`
          ctx.textBaseline = 'top'
          ctx.textAlign = cell.isIndex ? 'right' : 'left'
          const textX = cell.isIndex ? x + colWidth - paddingX : x + paddingX
          let lineY = y + paddingY
          for (const line of cell.lines) {
            ctx.fillText(line, textX, lineY)
            lineY += fontSize + 4
          }
        }

        // 右边框
        ctx.strokeStyle = borderColor
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x + colWidth - 0.5, y)
        ctx.lineTo(x + colWidth - 0.5, y + rowHeight)
        ctx.stroke()

        x += colWidth
      }
      // 下边框
      ctx.strokeStyle = borderColor
      ctx.beginPath()
      ctx.moveTo(0, y + rowHeight - 0.5)
      ctx.lineTo(totalWidth, y + rowHeight - 0.5)
      ctx.stroke()

      y += rowHeight
    }

    return canvas
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('canvas.toBlob 返回空值'))
      }, 'image/png')
    })
  }

  function imageFileName() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    return `mdshare-table-${stamp}.png`
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function flashButton(button, value, isError = false) {
    if (!button) return
    const original = button.dataset.originalLabel || text.image
    button.textContent = value
    button.classList.toggle('error', isError)
    button.classList.toggle('md-table-image-share-done', !isError)
    clearTimeout(button.dataset.flashTimer)
    button.dataset.flashTimer = setTimeout(() => {
      button.textContent = original
      button.classList.remove('error', 'md-table-image-share-done')
    }, 1800)
  }

  async function shareTableImage(table, button) {
    flashButton(button, text.generating)
    try {
      const blob = await canvasToBlob(makeTableCanvas(table))
      const name = imageFileName()
      const file = new File([blob], name, { type: 'image/png' })

      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: name })
          flashButton(button, text.shared)
          return
        } catch (err) {
          // 用户取消分享不应视为失败
          if (err && err.name === 'AbortError') {
            flashButton(button, button.dataset.originalLabel || text.image)
            return
          }
          // 其它错误继续走降级
        }
      }

      if (navigator.clipboard && window.ClipboardItem) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
          flashButton(button, text.copied)
          return
        } catch {}
      }

      downloadBlob(blob, name)
      flashButton(button, text.downloaded)
    } catch (err) {
      console.error('表格图片导出失败:', err)
      flashButton(button, text.failed, true)
    }
  }


  function enhanceTable(table) {
    const headerRow = table.tHead?.rows[0]
    const body = table.tBodies[0]
    if (!headerRow || !body || table.dataset.mdTableEnhanced) return

    table.dataset.mdTableEnhanced = 'true'
    table.classList.add('md-data-table')

    const originalRows = Array.from(body.rows).map((row, originalIndex) => ({
      row,
      originalIndex,
    }))
    const columnCount = headerRow.cells.length + 1
    const sortRules = []
    const columnFilters = Array(columnCount).fill('')
    const hiddenColumns = new Set()

    const indexHeader = document.createElement('th')
    indexHeader.className = 'md-table-row-index'
    indexHeader.scope = 'col'
    indexHeader.title = '相对行号，从 1 开始'
    headerRow.insertBefore(indexHeader, headerRow.firstChild)

    for (const item of originalRows) {
      const cell = document.createElement('td')
      cell.className = 'md-table-row-index'
      cell.textContent = item.originalIndex + 1
      item.row.insertBefore(cell, item.row.firstChild)
    }

    const shell = document.createElement('div')
    shell.className = 'md-table-shell'
    const toolbar = document.createElement('div')
    toolbar.className = 'md-table-toolbar'
    const controls = document.createElement('div')
    controls.className = 'md-table-controls'
    const count = document.createElement('span')
    count.className = 'md-table-count'
    count.setAttribute('aria-live', 'polite')
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'md-table-search'
    search.placeholder = '筛选全部列'
    search.setAttribute('aria-label', '筛选全部列')
    const filterToggle = createButton('筛选', 'md-table-action', '显示或隐藏按列筛选')
    const imageShare = createButton(text.image, 'md-table-action md-table-image-share', text.imageTitle)
    imageShare.dataset.originalLabel = text.image
    const columnToggle = createButton('列显示', 'md-table-action md-table-column-toggle', '显示或隐藏指定列')
    const reset = createButton('重置', 'md-table-action', '清除当前表格的排序和筛选')
    controls.append(search, filterToggle, columnToggle, imageShare, reset)
    toolbar.append(count, controls)

    const scroll = document.createElement('div')
    scroll.className = 'md-table-scroll'
    table.parentNode.insertBefore(shell, table)
    scroll.appendChild(table)
    shell.append(toolbar, scroll)

    const filterRow = document.createElement('tr')
    filterRow.className = 'md-table-filter-row'
    for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
      const cell = document.createElement('th')
      if (columnIndex === 0) cell.className = 'md-table-row-index'
      const input = document.createElement('input')
      input.type = 'search'
      input.placeholder = columnIndex === 0 ? '#' : '筛选'
      input.setAttribute('aria-label', columnIndex === 0 ? '筛选相对行号' : `筛选第 ${columnIndex} 列`)
      input.title = '支持文本、正则 /表达式/i、数值比较 >=10 和区间 10..20'
      input.addEventListener('input', () => {
        columnFilters[columnIndex] = input.value
        apply()
      })
      cell.appendChild(input)
      filterRow.appendChild(cell)
    }
    table.tHead.appendChild(filterRow)

    const headers = Array.from(headerRow.cells)
    for (let columnIndex = 0; columnIndex < headers.length; columnIndex++) {
      const cell = headers[columnIndex]
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'md-table-sort'
      if (columnIndex === 0) button.classList.add('md-table-row-index-label')
      button.title = text.sortTitle
      const label = document.createElement('span')
      label.className = 'md-table-sort-label'
      if (columnIndex === 0) {
        label.textContent = '#'
      } else {
        while (cell.firstChild) label.appendChild(cell.firstChild)
      }
      const marker = document.createElement('span')
      marker.className = 'md-table-sort-marker'
      marker.setAttribute('aria-hidden', 'true')
      button.append(label, marker)
      button.addEventListener('click', (event) => {
        updateSort(columnIndex, event.shiftKey)
      })
      cell.appendChild(button)

      // 列宽拖拽手柄（首列序号列固定宽度，不拖拽）
      if (columnIndex > 0) {
        const resizer = document.createElement('span')
        resizer.className = 'md-table-resizer'
        resizer.setAttribute('role', 'separator')
        resizer.setAttribute('aria-orientation', 'vertical')
        resizer.title = '拖拽调整列宽'
        cell.appendChild(resizer)
        resizer.addEventListener('pointerdown', (event) =>
          startColumnResize(event, columnIndex, resizer),
        )
      }
    }

    // ===== 列显示弹窗（隐藏/显示指定列）=====
    const columnPopup = document.createElement('div')
    columnPopup.className = 'md-table-column-popup'
    const columnPopupTitle = document.createElement('div')
    columnPopupTitle.className = 'md-table-column-popup-title'
    columnPopupTitle.textContent = '显示列'
    columnPopup.appendChild(columnPopupTitle)
    const columnPopupList = document.createElement('div')
    columnPopupList.className = 'md-table-column-popup-list'
    columnPopup.appendChild(columnPopupList)

    for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
      const label = columnIndex === 0
        ? '#'
        : (headers[columnIndex]?.querySelector('.md-table-sort-label')?.textContent || `列 ${columnIndex}`)
      const item = document.createElement('label')
      item.className = 'md-table-column-item'
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = true
      checkbox.dataset.column = String(columnIndex)
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) hiddenColumns.delete(columnIndex)
        else hiddenColumns.add(columnIndex)
        columnToggle.classList.toggle('active', hiddenColumns.size > 0)
        applyColumnVisibility()
      })
      const text = document.createElement('span')
      text.textContent = label
      item.append(checkbox, text)
      columnPopupList.appendChild(item)
    }

    toolbar.appendChild(columnPopup)

    columnToggle.addEventListener('click', (event) => {
      event.stopPropagation()
      columnPopup.classList.toggle('show')
    })

    document.addEventListener('click', (event) => {
      if (!columnPopup.contains(event.target) && event.target !== columnToggle) {
        columnPopup.classList.remove('show')
      }
    })

    // 用 <colgroup> 锁定列宽，配合 table-layout: fixed 让拖拽生效
    const colgroup = document.createElement('colgroup')
    const colWidths = new Array(columnCount).fill(null) // null = 自动
    for (let c = 0; c < columnCount; c++) {
      const col = document.createElement('col')
      colgroup.appendChild(col)
    }
    table.insertBefore(colgroup, table.firstChild)

    function applyColumnWidths() {
      const cols = colgroup.children
      for (let c = 0; c < columnCount; c++) {
        if (colWidths[c] != null) {
          cols[c].style.width = colWidths[c] + 'px'
        } else {
          cols[c].style.width = ''
        }
      }
    }

    // 把当前各列宽度（auto 自适应结果）快照进 <col>，并切到 fixed 锁定，
    // 之后只改动被拖拽的列，其余列保持原宽度。
    function freezeColumnWidths() {
      const row = table.rows[0]
      if (row) {
        for (let c = 0; c < columnCount; c++) {
          const cell = row.cells[c]
          if (cell && colWidths[c] == null) {
            colWidths[c] = Math.max(40, Math.round(cell.getBoundingClientRect().width))
          }
        }
      }
      table.classList.add('md-table-fixed')
      applyColumnWidths()
    }

    let resizing = false
    function startColumnResize(event, columnIndex, resizer) {
      // 阻止点击触发排序
      event.preventDefault()
      event.stopPropagation()
      if (resizing) return
      resizing = true

      // 首次拖拽：先把当前自适应宽度快照进 <col> 再切 fixed，避免其余列被重排
      if (!table.classList.contains('md-table-fixed')) {
        freezeColumnWidths()
      }

      const startX = event.clientX
      const startWidth = headers[columnIndex].getBoundingClientRect().width
      resizer.setPointerCapture?.(event.pointerId)
      document.body.classList.add('md-table-resizing')

      function onMove(moveEvent) {
        const delta = moveEvent.clientX - startX
        const next = Math.max(40, Math.round(startWidth + delta))
        colWidths[columnIndex] = next
        applyColumnWidths()
      }
      function onUp(upEvent) {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        document.removeEventListener('pointercancel', onUp)
        resizer.releasePointerCapture?.(upEvent.pointerId)
        document.body.classList.remove('md-table-resizing')
        resizing = false
      }
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
      document.addEventListener('pointercancel', onUp)
    }

    imageShare.addEventListener('click', () => shareTableImage(table, imageShare))

    function getValue(item, columnIndex) {
      if (columnIndex === 0) return String(item.originalIndex + 1)
      return getText(item.row.cells[columnIndex])
    }

    function updateSort(columnIndex, preserveExisting) {
      const existingIndex = sortRules.findIndex((rule) => rule.columnIndex === columnIndex)
      const existing = sortRules[existingIndex]
      let direction = 'asc'
      if (existing?.direction === 'asc') direction = 'desc'
      if (existing?.direction === 'desc') direction = null

      if (!preserveExisting) sortRules.length = 0
      if (existingIndex !== -1 && preserveExisting) sortRules.splice(existingIndex, 1)
      if (direction) sortRules.push({ columnIndex, direction })
      apply()
    }

    function updateSortMarkers() {
      for (const [columnIndex, cell] of headers.entries()) {
        const marker = cell.querySelector('.md-table-sort-marker')
        const ruleIndex = sortRules.findIndex((rule) => rule.columnIndex === columnIndex)
        const rule = sortRules[ruleIndex]
        marker.textContent = !rule
          ? ''
          : String.fromCharCode(rule.direction === 'asc' ? 9650 : 9660) +
            (sortRules.length > 1 ? ruleIndex + 1 : '')
      }
    }

    function applyColumnVisibility() {
      for (const row of table.rows) {
        for (const cell of row.cells) {
          const columnIndex = cell.cellIndex
          cell.style.display = hiddenColumns.has(columnIndex) ? 'none' : ''
        }
      }
      // 同步 <colgroup>，折叠隐藏列占用宽度
      const cols = colgroup.children
      for (let c = 0; c < cols.length; c++) {
        cols[c].style.display = hiddenColumns.has(c) ? 'none' : ''
      }
    }

    function apply() {
      const globalFilter = search.value.trim().toLocaleLowerCase()
      const filtered = originalRows.filter((item) => {
        const values = Array.from({ length: columnCount }, (_, columnIndex) => getValue(item, columnIndex))
        if (globalFilter && !values.some((value) => value.toLocaleLowerCase().includes(globalFilter))) {
          return false
        }
        return values.every((value, columnIndex) => matchesFilter(value, columnFilters[columnIndex]))
      })

      filtered.sort((left, right) => {
        for (const rule of sortRules) {
          const compared = compareValues(getValue(left, rule.columnIndex), getValue(right, rule.columnIndex))
          if (compared !== 0) return rule.direction === 'asc' ? compared : -compared
        }
        return left.originalIndex - right.originalIndex
      })

      const visible = new Set(filtered)
      for (const item of originalRows) item.row.hidden = !visible.has(item)
      for (const item of filtered) body.appendChild(item.row)
      count.textContent = `${filtered.length} / ${originalRows.length} 行`
      updateSortMarkers()
      applyColumnVisibility()
    }

    search.addEventListener('input', apply)
    filterToggle.addEventListener('click', () => {
      shell.classList.toggle('show-column-filters')
      filterToggle.classList.toggle('active', shell.classList.contains('show-column-filters'))
    })
    reset.addEventListener('click', () => {
      search.value = ''
      sortRules.length = 0
      columnFilters.fill('')
      filterRow.querySelectorAll('input').forEach((input) => {
        input.value = ''
      })
      // 回到按文字自适应：清空已拖拽列宽并解除 fixed
      colWidths.fill(null)
      table.classList.remove('md-table-fixed')
      applyColumnWidths()
      // 复位隐藏列
      hiddenColumns.clear()
      columnPopupList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = true })
      columnToggle.classList.remove('active')
      applyColumnVisibility()
      apply()
    })

    apply()
  }

  function enhanceMarkdownTables(root = document) {
    root.querySelectorAll('table:not([data-md-table-enhanced])').forEach(enhanceTable)
  }

  window.enhanceMarkdownTables = enhanceMarkdownTables
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => enhanceMarkdownTables())
  } else {
    enhanceMarkdownTables()
  }
})()
