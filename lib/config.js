const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const chokidar = require('chokidar')
const yaml = require('js-yaml')
const { generateSlug } = require('./slug')

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])

let configCache = null
let shareIndex = []
let watcher = null
let reloadTimer = null
let onUpdateCallback = null
let isSaving = false

/**
 * 解析大小字符串为字节数
 * 支持: B, KB, MB, GB, TB; "0" 表示不限制
 */
function parseSize(str) {
  if (str === undefined || str === null) return Infinity
  const s = String(str).trim().toUpperCase()
  if (s === '0' || s === '' || s === 'INFINITY') return Infinity

  const match = s.match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)?$/)
  if (!match) return Infinity

  const num = parseFloat(match[1])
  const unit = match[2] || 'B'
  const units = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }
  return Math.floor(num * (units[unit] || 1))
}

/**
 * 生成稳定分享 ID
 */
function generateShareId(target, slug) {
  return crypto.createHash('sha256').update(target + slug).digest('hex').slice(0, 8)
}

/**
 * 校验单个 target 文件大小是否超限
 */
function checkFileSize(rootDir, target, maxBytes) {
  if (maxBytes === Infinity) return false
  const fullPath = path.resolve(rootDir, target)
  try {
    const stat = fs.statSync(fullPath)
    return stat.isFile() && stat.size > maxBytes
  } catch {
    return false
  }
}

/**
 * 判断目录内（递归）是否包含任意 .md 文件
 * 跳过 . 开头的隐藏目录与 node_modules
 */
function dirContainsMarkdown(dirPath, depth = 0) {
  if (depth > 20) return false
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.name === 'node_modules') continue
      if (entry.isDirectory()) {
        if (dirContainsMarkdown(path.join(dirPath, entry.name), depth + 1)) return true
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

/**
 * 扫描根目录，为未在 YAML 中显式配置的 .md 文件 / 含 .md 的文件夹
 * 自动生成无密码分享
 */
function scanRootDirForShares(rootDir, maxFileSize, explicitTargets) {
  const autoShares = []
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (explicitTargets.has(entry.name)) continue

      if (entry.isFile() && entry.name.endsWith('.md')) {
        const slug = generateSlug(entry.name, '')
        const id = generateShareId(entry.name, slug)
        const oversized = maxFileSize !== Infinity && checkFileSize(rootDir, entry.name, maxFileSize)

        autoShares.push({
          target: entry.name,
          slug,
          password: '',
          id,
          isImage: false,
          oversized,
          _auto: true,
        })
      } else if (entry.isDirectory()) {
        // 仅当文件夹内（递归）含 .md 文件时才自动生成分享
        if (!dirContainsMarkdown(path.join(rootDir, entry.name))) continue

        const slug = generateSlug(entry.name, '')
        const id = generateShareId(entry.name, slug)

        autoShares.push({
          target: entry.name,
          slug,
          password: '',
          id,
          isImage: false,
          isFolder: true,
          oversized: false,
          _auto: true,
        })
      }
    }
  } catch (err) {
    console.error(`[config] 扫描根目录自动生成分享失败:`, err.message)
  }
  return autoShares
}

/**
 * 重新生成自动分享（在 CLI 覆盖 rootDir 后调用）
 */
function regenerateAutoShares(cfg) {
  if (!cfg) return cfg
  const explicitShares = (cfg.shares || []).filter(s => !s._auto)
  const explicitTargets = new Set(explicitShares.map(s => s.target))
  const autoShares = scanRootDirForShares(cfg.rootDir, cfg.maxFileSize, explicitTargets)
  cfg.shares = explicitShares.concat(autoShares)
  return cfg
}

/**
 * 将自动生成的分享写回 YAML 配置文件，确保分享持久化
 */
function saveAutoSharesToConfig(configPath, doc, autoShares, publicUrl) {
  if (!configPath || !doc) return

  const baseUrl = (publicUrl || 'http://localhost:3000').replace(/\/+$/, '')
  let changed = false
  let added = 0

  // 为新自动条目写入完整信息
  if (autoShares && autoShares.length > 0) {
    const existingTargets = new Set((doc.shares || []).map(s => s.target))
    if (!doc.shares) doc.shares = []
    for (const s of autoShares) {
      if (!existingTargets.has(s.target)) {
        const entry = {
          target: s.target,
          slug: s.slug,
          id: s.id,
          link: `${baseUrl}/${s.id}/${s.slug}`,
        }
        if (s.isFolder) entry.isFolder = true
        doc.shares.push(entry)
        added++
        changed = true
      }
    }
  }

  // 补全已有条目中缺失的 id/slug/link
  if (doc.shares) {
    for (const s of doc.shares) {
      if (!s.id || !s.slug) {
        const slug = s.slug || generateSlug(path.basename(s.target), '')
        const id = s.id || generateShareId(s.target, slug)
        s.slug = slug
        s.id = id
        changed = true
      }
      if (!s.link) {
        s.link = `${baseUrl}/${s.id}/${s.slug}`
        changed = true
      }
    }
  }

  if (!changed) return

  isSaving = true
  try {
    const out = yaml.dump(doc, { indent: 2, lineWidth: -1, noRefs: true })
    fs.writeFileSync(configPath, out, 'utf-8')
    console.log(`[config] 已将 ${added} 个自动分享写入配置文件`)
  } catch (err) {
    console.error(`[config] 写入配置文件失败:`, err.message)
  } finally {
    isSaving = false
  }
}

/**
 * 加载并解析配置文件
 */
function loadConfig(configPath) {
  try {
    const raw = fs.readFileSync(configPath, 'utf-8')
    const doc = yaml.load(raw)

    if (!doc || typeof doc !== 'object') {
      console.warn(`[config] 配置文件格式无效，保留上一份有效配置`)
      return configCache
    }

    const rootDir = path.resolve(doc.dir || '.')
    const maxFileSize = parseSize(doc.maxFileSize ?? '50MB')
    const port = doc.port || 3000
    const publicUrl = (doc.publicUrl || `http://localhost:${port}`).replace(/\/+$/, '')

    const explicitTargets = new Set()
    const shares = (doc.shares || []).map((s) => {
      explicitTargets.add(s.target)

      const slug = s.slug
        ? s.slug.trim()
        : generateSlug(path.basename(s.target), '')

      const id = generateShareId(s.target, slug)
      const ext = path.extname(s.target).toLowerCase()
      const isImage = IMAGE_EXTS.has(ext)

      // 文件夹分享：target 指向目录；兼容 YAML 中显式声明的 isFolder
      let isFolder = !!s.isFolder
      try {
        if (!isFolder) {
          isFolder = fs.statSync(path.resolve(rootDir, s.target)).isDirectory()
        }
      } catch {}

      const oversized = !isFolder && maxFileSize !== Infinity && checkFileSize(rootDir, s.target, maxFileSize)

      return {
        target: s.target,
        slug,
        password: s.password || '',
        id,
        isImage,
        isFolder,
        oversized,
      }
    })

    // 自动生成根目录下未显式配置的 .md 文件的分享链接
    const autoShares = scanRootDirForShares(rootDir, maxFileSize, explicitTargets)

    // 将自动生成的分享持久化到配置文件（含完整 link）
    saveAutoSharesToConfig(configPath, doc, autoShares, publicUrl)

    const allShares = shares.concat(autoShares)

    configCache = { rootDir, port, maxFileSize, publicUrl, shares: allShares }
    console.log(`[config] 配置加载成功: port=${port}, dir=${rootDir}, maxFileSize=${maxFileSize === Infinity ? 'unlimited' : maxFileSize + 'B'}, shares=${allShares.length} (显式 ${shares.length}, 自动 ${autoShares.length})`)
    return configCache
  } catch (err) {
    if (err.code === 'ENOENT') {
      return null
    }
    console.error(`[config] 配置加载失败:`, err.message)
    return configCache
  }
}

/**
 * 初始化配置模块：加载 + 监听
 */
function initConfig(configPath, callback) {
  onUpdateCallback = callback

  const cfg = loadConfig(configPath)
  if (cfg) {
    configCache = cfg
  }

  startWatcher(configPath)
  return getConfig()
}

/**
 * 启动 chokidar 监听配置文件变更
 */
function startWatcher(configPath) {
  if (watcher) {
    watcher.close()
  }

  watcher = chokidar.watch(configPath, {
    ignored: /(^|[/\\])\./,
    persistent: true,
    ignoreInitial: true,
  })

  watcher.on('change', () => {
    if (isSaving) return
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      console.log('[config] 配置文件变更，重新加载...')
      const newCfg = loadConfig(configPath)
      if (newCfg) {
        const oldShares = configCache ? configCache.shares || [] : []
        configCache = newCfg
        if (onUpdateCallback) {
          onUpdateCallback(configCache, oldShares)
        }
      }
    }, 300)
  })

  watcher.on('error', (err) => {
    console.error('[config] 监听错误:', err.message)
  })
}

/**
 * 获取当前配置
 */
function getConfig() {
  if (configCache) return configCache
  const rootDir = path.resolve('.')
  const maxFileSize = parseSize('50MB')
  const autoShares = scanRootDirForShares(rootDir, maxFileSize, new Set())
  return { rootDir, port: 3000, maxFileSize, publicUrl: 'http://localhost:3000', shares: autoShares }
}

function destroy() {
  if (watcher) watcher.close()
}

module.exports = { initConfig, getConfig, parseSize, scanRootDirForShares, regenerateAutoShares, destroy }