const fs = require('fs')
const path = require('path')
const express = require('express')
const http = require('http')
const { Server } = require('socket.io')
const config = require('./lib/config')
const tree = require('./lib/tree')
const renderer = require('./lib/renderer')
const watcher = require('./lib/watcher')

const app = express()
const server = http.createServer(app)
const PUBLIC_DIR = path.join(__dirname, 'public')

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

let activeConfig = null

// 解析命令行参数
function parseArgs() {
  const args = process.argv.slice(2)
  const opts = {}
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--dir': case '-d': opts.dir = args[++i]; break
      case '--port': case '-p': opts.port = parseInt(args[++i], 10); break
      case '--config': case '-c': opts.config = args[++i]; break
      case '--max-size': case '-m': opts.maxSize = args[++i]; break
      case '--watch': case '-w': opts.watch = args[++i] !== 'false'; break
    }
  }
  return opts
}

const cliOpts = parseArgs()

// 获取配置路径
const configPath = path.resolve(cliOpts.config || './mdshare.yaml')

// 初始化配置
activeConfig = config.initConfig(configPath, (newCfg, oldShares) => {
  activeConfig = newCfg
  io.emit('shares-updated', formatShares(newCfg.shares || []))
})

// CLI 参数覆盖配置
if (cliOpts.port) activeConfig.port = cliOpts.port
if (cliOpts.dir) activeConfig.rootDir = path.resolve(cliOpts.dir)
if (cliOpts.maxSize) {
  const parsed = config.parseSize(cliOpts.maxSize)
  if (parsed !== Infinity) {
    activeConfig.maxFileSize = parsed
  }
}

// CLI 覆盖后重新生成自动分享（因为 rootDir 可能变了）
config.regenerateAutoShares(activeConfig)

// 从 publicUrl 提取反代路径前缀（如 /share）
let basePath = ''
try {
  const url = new URL(activeConfig.publicUrl || '')
  basePath = url.pathname.replace(/\/+$/, '')
} catch {}

// Socket.IO 需匹配反代路径
const io = new Server(server, {
  path: basePath ? `${basePath}/socket.io` : '/socket.io',
})

const PORT = activeConfig.port || 3000
const ROOT_DIR = activeConfig.rootDir || path.resolve('.')
const MAX_FILE_SIZE = activeConfig.maxFileSize !== undefined ? activeConfig.maxFileSize : config.parseSize('50MB')

// 确保 rootDir 存在
if (!fs.existsSync(ROOT_DIR)) {
  console.error(`根目录不存在: ${ROOT_DIR}`)
  process.exit(1)
}

app.use(express.json())

// 文件树 API
app.get('/api/tree', (req, res) => {
  const shares = activeConfig.shares || []
  const shareTargets = shares.length > 0 ? new Set(shares.map(s => s.target)) : null
  const fileTree = tree.buildTree(ROOT_DIR, MAX_FILE_SIZE, shareTargets)
  res.json(fileTree)
})

// 内容 API
app.get('/api/content', (req, res) => {
  const filePath = req.query.path
  if (!filePath) return res.status(400).json({ error: '缺少 path 参数' })

  // 有分享配置时，仅允许访问配置过的 target
  const shares = activeConfig.shares || []
  if (shares.length > 0) {
    const isTarget = shares.some(s => s.target === filePath)
    if (!isTarget) return res.status(403).json({ error: '未配置分享，无法访问' })
  }

  const fullPath = path.resolve(ROOT_DIR, filePath)

  // 安全检查：确保解析后的路径在 ROOT_DIR 内
  if (!fullPath.startsWith(ROOT_DIR)) {
    return res.status(403).json({ error: '禁止访问' })
  }

  try {
    const stat = fs.statSync(fullPath)

    if (stat.isDirectory()) {
      const result = renderer.renderFolder(fullPath, MAX_FILE_SIZE, ROOT_DIR)
      res.json(result)
    } else if (stat.isFile() && fullPath.endsWith('.md')) {
      // 检查文件大小
      if (MAX_FILE_SIZE !== Infinity && stat.size > MAX_FILE_SIZE) {
        return res.status(413).json({
          html: `<div class="error-message">文件过大 (${formatSize(stat.size)})，超过限制 (${formatSize(MAX_FILE_SIZE)})，无法渲染</div>`,
          headings: [],
          oversized: true,
        })
      }
      const result = renderer.renderFile(fullPath, MAX_FILE_SIZE)
      res.json(result)
    } else {
      res.status(400).json({ error: '不支持的文件类型' })
    }
  } catch (err) {
    res.status(404).json({ error: '文件不存在' })
  }
})

// 分享列表 API
app.get('/api/shares', (req, res) => {
  const shares = activeConfig.shares || []
  res.json(formatShares(shares))
})

function formatShares(shares) {
  return shares.map((s) => ({
    id: s.id,
    slug: s.slug,
    target: s.target,
    hasPassword: !!s.password,
    isImage: !!s.isImage,
    isFolder: !!s.isFolder,
    oversized: !!s.oversized,
  }))
}

// 静态文件服务（内容目录）：同时支持 /static 与 /share/static 前缀
// 注意：存在分享配置时全局 /static 关闭，避免未授权者直接下载任意内容；
// 分享页资源一律走受控的 /<id>/asset/ 路由。仅“无分享”本地浏览模式保留 /static。
function serveContentStatic(req, res) {
  if ((activeConfig.shares || []).length > 0) {
    return res.status(403).send('禁止访问')
  }
  // req.path 在挂载中间件下保留百分号编码，需先解码再拼路径
  let decodedPath
  try {
    decodedPath = decodeURIComponent(req.path)
  } catch {
    return res.status(400).send('路径编码错误')
  }
  const requestedPath = path.resolve(ROOT_DIR, '.' + decodedPath)
  if (!requestedPath.startsWith(ROOT_DIR)) {
    return res.status(403).send('禁止访问')
  }

  try {
    const stat = fs.statSync(requestedPath)
    if (MAX_FILE_SIZE !== Infinity && stat.size > MAX_FILE_SIZE) {
      return res.status(413).send('文件过大')
    }
    res.sendFile(requestedPath)
  } catch {
    res.status(404).send('文件不存在')
  }
}

app.use('/static', serveContentStatic)
app.use('/share/static', serveContentStatic)

// 分享链接访问 — 同时支持 /share/:id/:slug 和 /:id/:slug
// :id 限定为 8 位十六进制，避免与 api/* 等路径冲突
function getAssetBase(reqPath) {
  return reqPath.startsWith('/share/') ? '/share' : ''
}

function sendWithBase(req, res, filename) {
  const base = getAssetBase(req.path)
  const filePath = path.join(PUBLIC_DIR, filename)
  let content = fs.readFileSync(filePath, 'utf-8')
  if (base) {
    content = content.replace(/href="\//g, `href="${base}/`).replace(/src="\//g, `src="${base}/`)
  }
  res.send(content)
}

function escapeHtmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sendShareHtml(req, res, html, title) {
  const base = getAssetBase(req.path)
  const katexCss = '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">'
  const sharedHead = `<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtmlAttr(title)} - mdshare</title>${katexCss}<link rel="stylesheet" href="${base}/style.css">`
  const sharedScripts = `<script src="${base}/table-enhancer.js"></script>`
  res.send(`<!DOCTYPE html><html lang="zh-CN"><head>${sharedHead}</head><body><div class="share-container"><article class="content">${html}</article></div>${sharedScripts}</body></html>`)
}

// 构建文件夹索引页：列出该目录下的子目录与文件，每条指向独立的深层链接
function buildFolderIndex(dirPath, targetPath, base, id, title) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    const dirs = []
    const mdFiles = []
    const otherFiles = []
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const abs = path.join(dirPath, e.name)
      const rel = path.relative(targetPath, abs).split(path.sep).join('/')
      if (e.isDirectory()) dirs.push({ name: e.name, rel })
      else if (e.isFile()) {
        if (e.name.toLowerCase().endsWith('.md')) mdFiles.push({ name: e.name, rel })
        else otherFiles.push({ name: e.name, rel })
      }
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name))
    mdFiles.sort((a, b) => a.name.localeCompare(b.name))
    otherFiles.sort((a, b) => a.name.localeCompare(b.name))

    const items = []
    for (const d of dirs) {
      const href = `${base}/${id}/${encodeURI(d.rel)}`
      items.push(`<li class="fi-item fi-dir"><span class="fi-icon">📁</span><a href="${escapeHtmlAttr(href)}">${escapeHtmlAttr(d.rel + '/')}</a></li>`)
    }
    for (const f of mdFiles) {
      const href = `${base}/${id}/${encodeURI(f.rel)}`
      items.push(`<li class="fi-item fi-file"><span class="fi-icon">📄</span><a href="${escapeHtmlAttr(href)}">${escapeHtmlAttr(f.rel)}</a></li>`)
    }
    for (const f of otherFiles) {
      const href = `${base}/${id}/${encodeURI(f.rel)}`
      items.push(`<li class="fi-item fi-file fi-download"><span class="fi-icon">📦</span><a href="${escapeHtmlAttr(href)}">${escapeHtmlAttr(f.rel)}</a></li>`)
    }

    if (items.length === 0) {
      return `<div class="folder-index"><h1 class="fi-title">📁 ${escapeHtmlAttr(title)}</h1><p class="fi-empty">该文件夹为空</p></div>`
    }
    return `<div class="folder-index"><h1 class="fi-title">📁 ${escapeHtmlAttr(title)}</h1><ul class="file-list">${items.join('')}</ul></div>`
  } catch (err) {
    return `<div class="error-message">读取文件夹失败: ${escapeHtmlAttr(err.message)}</div>`
  }
}

// 受控资源访问：/<id>/asset/<相对分享目录路径>
// 仅在对应分享存在、且资源位于该分享目录内（含密码验证）时才返回，杜绝越权
function handleAsset(req, res) {
  const { id } = req.params
  const sub = req.params[0] || ''
  const shares = activeConfig.shares || []
  const share = shares.find((s) => s.id === id)

  if (!share) return res.status(404).send('文件不存在')

  const targetPath = path.resolve(ROOT_DIR, share.target)
  if (!targetPath.startsWith(ROOT_DIR)) return res.status(403).send('禁止访问')

  // 有密码且未验证
  if (share.password) {
    const token = req.query.token
    if (!token || token !== generateToken(share.password)) {
      return res.status(403).send('禁止访问')
    }
  }

  let decoded
  try {
    decoded = decodeURIComponent(sub)
  } catch {
    decoded = sub
  }
  const assetPath = path.resolve(targetPath, decoded)
  if (!assetPath.startsWith(targetPath) || !assetPath.startsWith(ROOT_DIR)) {
    return res.status(403).send('禁止访问')
  }
  try {
    const stat = fs.statSync(assetPath)
    if (MAX_FILE_SIZE !== Infinity && stat.size > MAX_FILE_SIZE) {
      return res.status(413).send('文件过大')
    }
    const ext = path.extname(assetPath).toLowerCase()
    const contentType = MIME_TYPES[ext] || 'application/octet-stream'
    res.setHeader('Content-Type', contentType)
    res.sendFile(assetPath)
  } catch {
    res.status(404).send('文件不存在')
  }
}

function handleShare(req, res) {
  const { id } = req.params
  const slug = req.params[0] || ''
  const base = getAssetBase(req.path)
  const shares = activeConfig.shares || []
  const share = shares.find((s) => s.id === id)

  if (!share) return sendWithBase(req, res, 'index.html')
  // 非文件夹分享：slug 必须精确匹配
  if (!share.isFolder && share.slug !== slug) return sendWithBase(req, res, 'index.html')

  // oversized 检查（仅精确匹配的分享目标）
  if (share.slug === slug && share.oversized) {
    return res.status(413).send(`<html><body><h1>413 文件过大</h1><p>该分享文件超过大小限制，无法访问。</p></body></html>`)
  }

  const targetPath = path.resolve(ROOT_DIR, share.target)
  if (!targetPath.startsWith(ROOT_DIR)) return res.status(403).send('禁止访问')

  // 图片分享 - 直接返回原始流
  if (share.isImage) {
    try {
      const stat = fs.statSync(targetPath)
      const ext = path.extname(targetPath).toLowerCase()
      const contentType = MIME_TYPES[ext] || 'application/octet-stream'

      if (share.password) {
        const token = req.query.token || req.cookies?.share_token?.[id]
        if (token !== generateToken(share.password)) {
          return res.redirect(`${base}/share.html?id=${id}&slug=${slug}&redirect=${encodeURIComponent(req.originalUrl)}`)
        }
      }

      res.setHeader('Content-Type', contentType)
      res.setHeader('Content-Length', stat.size)
      res.setHeader('Cache-Control', 'public, max-age=31536000')
      const stream = fs.createReadStream(targetPath)
      stream.pipe(res)
    } catch {
      res.status(404).send('文件不存在')
    }
    return
  }

  // 有密码且未验证
  if (share.password) {
    const token = req.query.token
    if (!token || token !== generateToken(share.password)) {
      return sendWithBase(req, res, 'share.html')
    }
  }

  // 文件夹深层链接：slug（子路径）不等于 share.slug 时，按子路径解析渲染
  if (share.isFolder && share.slug !== slug) {
    let decoded
    try {
      decoded = decodeURIComponent(slug)
    } catch {
      decoded = slug
    }
    const subPath = path.resolve(targetPath, decoded)
    if (!subPath.startsWith(targetPath) || !subPath.startsWith(ROOT_DIR)) {
      return res.status(403).send('禁止访问')
    }
    try {
      const stat = fs.statSync(subPath)
      const subLinkBase = `${base}/${id}`

      if (stat.isDirectory()) {
        const html = buildFolderIndex(subPath, targetPath, base, id, decoded)
        return sendShareHtml(req, res, html, decoded)
      }
      if (stat.isFile() && subPath.endsWith('.md')) {
        const mdRelSet = new Set(renderer.collectMdFiles(targetPath).map((f) => f.relativePath))
        const result = renderer.renderFile(subPath, MAX_FILE_SIZE)
        if (result.oversized) {
          return res.status(413).send(`<html><body><h1>413 文件过大</h1><p>该分享文件超过大小限制，无法访问。</p></body></html>`)
        }
        const relOfSub = path.relative(targetPath, subPath).split(path.sep).join('/')
        const currentRelDir = relOfSub.includes('/') ? relOfSub.slice(0, relOfSub.lastIndexOf('/')) : ''
        const html = renderer.rewriteFolderLinks(
          result.html,
          currentRelDir,
          targetPath,
          mdRelSet,
          ROOT_DIR,
          base,
          subLinkBase,
          id,
        )
        return sendShareHtml(req, res, html, decoded)
      }
      // 非 .md 文件 → 下载页面或直接下载
      if (stat.isFile()) {
        if (MAX_FILE_SIZE !== Infinity && stat.size > MAX_FILE_SIZE) {
          return res.status(413).send(`<html><body><h1>413 文件过大</h1><p>该分享文件超过大小限制，无法访问。</p></body></html>`)
        }
        const filename = path.basename(subPath)
        const relInTarget = path.relative(targetPath, subPath).split(path.sep).join('/')
        if (req.query.download === '1') {
          const ext = path.extname(subPath).toLowerCase()
          res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
          res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
          res.setHeader('Content-Length', stat.size)
          return fs.createReadStream(subPath).pipe(res)
        }
        const downloadUrl = `${base}/${id}/${encodeURI(relInTarget)}?download=1${req.query.token ? '&token=' + req.query.token : ''}`
        const sizeStr = formatSize(stat.size)
        const html = `<div class="file-download-page">
  <div class="fd-icon">📦</div>
  <h1 class="fd-name">${escapeHtmlAttr(filename)}</h1>
  <p class="fd-meta">文件大小: ${sizeStr}</p>
  <a class="fd-btn" href="${escapeHtmlAttr(downloadUrl)}">⬇ 下载文件</a>
</div>`
        return sendShareHtml(req, res, html, filename)
      }
      return res.status(400).send('不支持的文件类型')
    } catch {
      return res.status(404).send('文件不存在')
    }
  }

  // 精确匹配渲染（单文件 或 文件夹索引页）
  try {
    const stat = fs.statSync(targetPath)
    if (stat.isDirectory()) {
      const html = buildFolderIndex(targetPath, targetPath, base, id, share.slug)
      return sendShareHtml(req, res, html, share.slug)
    }
    if (stat.isFile() && targetPath.endsWith('.md')) {
      const result = renderer.renderFile(targetPath, MAX_FILE_SIZE)
      if (result.oversized) {
        return res.status(413).send(`<html><body><h1>413 文件过大</h1><p>该分享文件超过大小限制，无法访问。</p></body></html>`)
      }
      return sendShareHtml(req, res, result.html, share.slug)
    }

    // 通用文件下载（非 .md、非图片）
    if (stat.isFile()) {
      if (MAX_FILE_SIZE !== Infinity && stat.size > MAX_FILE_SIZE) {
        return res.status(413).send(`<html><body><h1>413 文件过大</h1><p>该分享文件超过大小限制，无法访问。</p></body></html>`)
      }
      const filename = path.basename(targetPath)
      // ?download=1 直接触发浏览器下载
      if (req.query.download === '1') {
        const ext = path.extname(targetPath).toLowerCase()
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
        res.setHeader('Content-Length', stat.size)
        return fs.createReadStream(targetPath).pipe(res)
      }
      // 显示下载页面
      const downloadUrl = `${base}/${id}/${slug}?download=1${req.query.token ? '&token=' + req.query.token : ''}`
      const sizeStr = formatSize(stat.size)
      const html = `<div class="file-download-page">
  <div class="fd-icon">📦</div>
  <h1 class="fd-name">${escapeHtmlAttr(filename)}</h1>
  <p class="fd-meta">文件大小: ${sizeStr}</p>
  <a class="fd-btn" href="${escapeHtmlAttr(downloadUrl)}">⬇ 下载文件</a>
</div>`
      return sendShareHtml(req, res, html, filename)
    }

    res.status(400).send('不支持的文件类型')
  } catch (err) {
    res.status(404).send('文件不存在')
  }
}

// 注册分享路由（无 /share 前缀 + 带 /share 前缀均支持）
// 使用 * 捕获子路径，支持文件夹分享的深层链接（如 /:id/子目录/文件.md）
// /<id> 与 /<id>/* 分别处理“仅 id（索引页）”与“id + 子路径（深层链接）”
// /<id>/asset/* 为受控资源访问，必须经由对应分享授权
app.get('/:id([a-f0-9]{8})/asset/*', handleAsset)
app.get('/share/:id([a-f0-9]{8})/asset/*', handleAsset)
app.get('/:id([a-f0-9]{8})/*', handleShare)
app.get('/share/:id([a-f0-9]{8})/*', handleShare)
app.get('/:id([a-f0-9]{8})', handleShare)
app.get('/share/:id([a-f0-9]{8})', handleShare)

// 验证分享密码
app.post('/api/verify-share-password', (req, res) => {
  const { id, password } = req.body
  const shares = activeConfig.shares || []
  const share = shares.find((s) => s.id === id)

  if (!share) return res.status(404).json({ error: '分享不存在' })

  if (share.password && password === share.password) {
    const token = generateToken(share.password)
    res.json({ success: true, token })
  } else if (!share.password) {
    res.json({ success: true, token: '' })
  } else {
    res.json({ success: false, error: '密码错误' })
  }
})

function generateToken(password) {
  const crypto = require('crypto')
  return crypto.createHash('sha256').update(password).digest('hex').slice(0, 16)
}

// 配置热更新后重新初始化 watcher
app.onConfigUpdate = (newCfg) => {
  if (cliOpts.watch !== false) {
    watcher.initWatcher(newCfg.rootDir || ROOT_DIR, io)
  }
}

// 静态 HTML 动态路径改写（放在 express.static 之前）
app.get('/share.html', (req, res) => sendWithBase(req, res, 'share.html'))
app.get('/share/', (req, res) => sendWithBase(req, res, 'index.html'))

// 静态文件服务
app.use('/share', express.static(PUBLIC_DIR))
app.use(express.static(PUBLIC_DIR))

// 初始化文件监听
if (cliOpts.watch !== false) {
  watcher.initWatcher(ROOT_DIR, io)
}

io.on('connection', (socket) => {
  console.log(`[socket.io] 客户端连接: ${socket.id}`)
  socket.on('disconnect', () => {
    console.log(`[socket.io] 客户端断开: ${socket.id}`)
  })
})

function formatSize(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + 'GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + 'MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + 'KB'
  return bytes + 'B'
}

server.listen(PORT, () => {
  console.log(`[mdshare] 服务器启动: http://localhost:${PORT}`)
  console.log(`[mdshare] 内容目录: ${ROOT_DIR}`)
  const shares = activeConfig.shares || []
  if (shares.length > 0) {
    console.log(`[mdshare] 分享链接:`)
    for (const s of shares) {
      console.log(`  http://localhost:${PORT}/${s.id}/${s.slug}`)
    }
  }
})
