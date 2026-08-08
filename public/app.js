const socket = io()

let currentPath = null
let fileTree = null

// 暴露当前打开的 Markdown 相对路径，供 line-compare.js 等模块使用
window.mdshareCurrentPath = () => currentPath

// DOM 元素
const fileTreeEl = document.getElementById('fileTree')
const contentEl = document.getElementById('content')
const tocListEl = document.getElementById('tocList')
const sharesListEl = document.getElementById('sharesList')
const refreshBtn = document.getElementById('refreshBtn')
const collapseBtn = document.getElementById('collapseBtn')
const darkModeToggle = document.getElementById('darkModeToggle')

// 暗色模式
let darkMode = localStorage.getItem('mdshare-dark') === 'true' ||
  (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)

function applyDarkMode() {
  if (darkMode) {
    document.documentElement.setAttribute('data-theme', 'dark')
    darkModeToggle.textContent = '☀️'
  } else {
    document.documentElement.removeAttribute('data-theme')
    darkModeToggle.textContent = '🌙'
  }
  localStorage.setItem('mdshare-dark', darkMode)
}

applyDarkMode()

darkModeToggle.addEventListener('click', () => {
  darkMode = !darkMode
  applyDarkMode()
})

// 侧栏折叠
let sidebarCollapsed = localStorage.getItem('mdshare-sidebar') === 'true'

function applySidebar() {
  const sidebar = document.querySelector('.sidebar')
  if (sidebarCollapsed) {
    sidebar.style.display = 'none'
    collapseBtn.textContent = '▶'
  } else {
    sidebar.style.display = 'flex'
    collapseBtn.textContent = '◀'
  }
  localStorage.setItem('mdshare-sidebar', sidebarCollapsed)
}

collapseBtn.addEventListener('click', () => {
  sidebarCollapsed = !sidebarCollapsed
  applySidebar()
})
applySidebar()

// 加载文件树
async function loadTree() {
  try {
    const res = await fetch('/api/tree')
    fileTree = await res.json()
    renderTree(fileTree)
  } catch (err) {
    console.error('加载文件树失败:', err)
  }
}

// 渲染文件树
function renderTree(node, container) {
  if (!container) {
    fileTreeEl.innerHTML = ''
    container = fileTreeEl
  }

  if (!node.children || node.children.length === 0) {
    if (!container.hasChildNodes()) {
      container.innerHTML = '<div style="padding:16px;color:var(--text-muted);font-size:13px;">暂无文件</div>'
    }
    return
  }

  for (const child of node.children) {
    if (child.type === 'folder') {
      const folderEl = document.createElement('div')
      folderEl.className = 'tree-item folder'
      folderEl.innerHTML = `<span class="icon">📁</span><span class="name">${escapeHtml(child.name)}</span>`
      const childrenContainer = document.createElement('div')
      childrenContainer.className = 'tree-children'
      childrenContainer.style.display = 'none'

      folderEl.addEventListener('click', () => {
        const isVisible = childrenContainer.style.display !== 'none'
        childrenContainer.style.display = isVisible ? 'none' : 'block'
        folderEl.querySelector('.icon').textContent = isVisible ? '📁' : '📂'
      })

      container.appendChild(folderEl)
      container.appendChild(childrenContainer)
      renderTree(child, childrenContainer)
    } else {
      const item = document.createElement('div')
      item.className = 'tree-item file'
      if (child.oversized) {
        item.classList.add('oversized')
        item.title = `文件过大 (${formatSize(child.size)})，无法浏览`
      } else if (child.shared === false) {
        item.classList.add('oversized')
        item.title = '未配置分享，无法访问'
      }
      item.dataset.path = child.path
      item.innerHTML = `<span class="icon">${child.shared === false ? '🔒' : '📄'}</span><span class="name">${escapeHtml(child.name)}</span>`

      if (!child.oversized && child.shared !== false) {
        item.addEventListener('click', () => {
          document.querySelectorAll('.tree-item.active').forEach(el => el.classList.remove('active'))
          item.classList.add('active')
          loadContent(child.path)
        })
      }

      container.appendChild(item)
    }
  }
}

// 加载内容
async function loadContent(filePath) {
  currentPath = filePath
  contentEl.innerHTML = '<div class="loading">加载中...</div>'
  tocListEl.innerHTML = ''

  try {
    const res = await fetch(`/api/content?path=${encodeURIComponent(filePath)}`)
    if (res.status === 413) {
      const data = await res.json()
      contentEl.innerHTML = data.html || '<div class="error-message">文件过大，无法渲染</div>'
      return
    }
    const data = await res.json()
    contentEl.innerHTML = data.html
    window.enhanceMarkdownTables?.(contentEl)
    renderToc(data.headings || [])
  } catch (err) {
    contentEl.innerHTML = '<div class="error-message">加载失败</div>'
  }
}

// 渲染目录
function renderToc(headings) {
  tocListEl.innerHTML = ''
  for (const h of headings) {
    const a = document.createElement('a')
    a.href = `#${h.id}`
    a.className = `toc-h${h.level}`
    a.textContent = h.text
    a.addEventListener('click', (e) => {
      e.preventDefault()
      const target = document.getElementById(h.id)
      if (target) target.scrollIntoView({ behavior: 'smooth' })
    })
    tocListEl.appendChild(a)
  }
}

// 加载分享列表
async function loadShares() {
  try {
    const res = await fetch('/api/shares')
    const shares = await res.json()
    renderShares(shares)
  } catch (err) {
    console.error('加载分享列表失败:', err)
  }
}

function renderShares(shares) {
  sharesListEl.innerHTML = ''
  if (shares.length === 0) {
    sharesListEl.innerHTML = '<div style="font-size:13px;color:var(--text-muted)">暂无分享</div>'
    return
  }

  for (const s of shares) {
    const a = document.createElement('a')
    a.className = 'share-link'
    if (s.oversized) {
      a.classList.add('oversized')
      a.title = '文件过大，无法访问'
    }
    a.href = s.oversized ? '#' : `/${s.id}/${s.slug}`
    a.target = '_blank'
    const badges = []
    if (s.hasPassword) badges.push('🔒')
    if (s.isFolder) badges.push('📁')
    if (s.isImage) badges.push('🖼️')
    if (s.oversized) badges.push('⚠️')
    a.innerHTML = `${escapeHtml(s.slug)} ${badges.map(b => `<span class="badge">${b}</span>`).join(' ')}`
    sharesListEl.appendChild(a)
  }
}

// 刷新
refreshBtn.addEventListener('click', () => {
  loadTree()
  loadShares()
  if (currentPath) loadContent(currentPath)
})

// WebSocket 事件
socket.on('file-changed', (data) => {
  console.log('文件变更:', data.path)
  if (currentPath === data.path) loadContent(data.path)
})

socket.on('file-added', () => {
  console.log('文件新增')
  loadTree()
})

socket.on('file-removed', () => {
  console.log('文件删除')
  loadTree()
})

socket.on('shares-updated', (shares) => {
  console.log('分享列表更新')
  renderShares(shares)
})

// 工具函数
function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}

function formatSize(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + 'GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + 'MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + 'KB'
  return bytes + 'B'
}

// 初始化
loadTree()
loadShares()
