const fs = require('fs')
const path = require('path')
const markdownit = require('markdown-it')
const texmath = require('markdown-it-texmath')
const anchor = require('markdown-it-anchor')
const hljs = require('highlight.js')

const md = markdownit({
  html: true,
  linkify: true,
  typographer: true,
  highlight(str, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre><code class="hljs language-${lang}">${hljs.highlight(str, { language: lang }).value}</code></pre>`
      } catch {}
    }
    return `<pre><code class="hljs">${md.utils.escapeHtml(str)}</code></pre>`
  },
})

md.use(texmath, {
  engine: require('katex'),
  delimiters: 'dollars',
})

const slugs = new Map()

md.use(anchor, {
  permalink: false,
  slugify(s) {
    const base = s
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fff]+/g, '-')
      .replace(/^-|-$/g, '')
    let slug = base
    let n = 1
    while (slugs.has(slug)) {
      slug = `${base}-${n++}`
    }
    slugs.set(slug, true)
    return slug
  },
})

const toc = require('markdown-it-toc-done-right')
md.use(toc, {
  slugify(s) {
    return s
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fff]+/g, '-')
      .replace(/^-|-$/g, '')
  },
})

/**
 * 渲染 Markdown 内容为 HTML + 标题树
 */
function render(markdown, filePath) {
  slugs.clear()

  const html = md.render(markdown)
  const headings = extractHeadings(markdown, filePath)

  return { html, headings }
}

/**
 * 渲染文件
 */
function renderFile(filePath, maxFileSize) {
  const stat = fs.statSync(filePath)
  if (maxFileSize !== Infinity && stat.size > maxFileSize) {
    return {
      html: `<div class="error-message">文件过大 (${formatSize(stat.size)})，超过限制 (${formatSize(maxFileSize)})，无法渲染</div>`,
      headings: [],
      oversized: true,
    }
  }

  const content = fs.readFileSync(filePath, 'utf-8')
  return {
    ...render(content, filePath),
    oversized: false,
  }
}

/**
 * 递归收集文件夹内所有 .md 文件（含子目录）
 * 跳过 . 开头的隐藏目录与 node_modules
 * 返回按相对路径排序的 [{ relativePath, absolutePath }]
 */
function collectMdFiles(dirPath, basePath = '') {
  const result = []
  let entries = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return result
  }

  entries.sort((a, b) => {
    if (a.isDirectory() && !b.isDirectory()) return -1
    if (!a.isDirectory() && b.isDirectory()) return 1
    return a.name.localeCompare(b.name)
  })

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (entry.name === 'node_modules') continue

    const absolutePath = path.join(dirPath, entry.name)
    const relativePath = basePath ? basePath + '/' + entry.name : entry.name

    if (entry.isDirectory()) {
      result.push(...collectMdFiles(absolutePath, relativePath))
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      result.push({ relativePath, absolutePath })
    }
  }

  return result
}

/**
 * 文件夹内相对链接改写：
 * - 指向文件夹内其他 .md 的链接 → #file-<锚点> 或 深层链接（subLinkBase）
 * - 指向图片/资源的相对链接 → /<shareId>/asset/<相对分享目录路径>（绑定分享，受控访问）
 *   未提供 shareId 时回退为 /<base>/static/<相对根目录路径>（本地无分享模式）
 * - 外部链接 / 锚点 / 站点根绝对路径 保持不变或按规则改写
 *
 * @param {string} shareId 分享 id，用于把资源绑定到该分享（越权防护）
 */
function rewriteFolderLinks(html, currentRelDir, folderPath, mdRelSet, rootDir, base, subLinkBase = null, shareId = null) {
  const attrRegex = /(href|src)=("([^"]*)"|'([^']*)')/g

  return html.replace(attrRegex, (match, attr, _q, dq, sq) => {
    const url = dq !== undefined ? dq : sq
    const quote = dq !== undefined ? '"' : "'"
    if (!url) return match

    // 跳过：协议链接、邮件、data、纯锚点
    if (/^(?:[a-z]+:|\/\/|mailto:|tel:|data:|#)/i.test(url)) return match

    // 站点根绝对路径：尝试解析为分享目录内的资源
    if (url.startsWith('/')) {
      const absFromRoot = path.resolve(rootDir, '.' + url)
      if (fs.existsSync(absFromRoot) && !absFromRoot.endsWith('.md')) {
        if (shareId) {
          const relInTarget = path.relative(folderPath, absFromRoot).split(path.sep).join('/')
          return `${attr}=${quote}${base}/${shareId}/asset/${relInTarget}${quote}`
        }
        const rel = path.relative(rootDir, absFromRoot).split(path.sep).join('/')
        return `${attr}=${quote}${base}/static/${rel}${quote}`
      }
      return match
    }

    // 相对路径：基于当前文件所在目录解析
    const resolved = path.posix
      .normalize(path.posix.join(currentRelDir || '', url))
      .replace(/^\.\//, '')

    // 1) 命中文件夹内的其他 md → 同页锚点 或 深层链接
    const mdCandidates = [resolved]
    if (!resolved.endsWith('.md')) mdCandidates.push(resolved + '.md')
    if (!resolved.endsWith('.md')) {
      mdCandidates.push(resolved.replace(/\/$/, '') + '/README.md')
      mdCandidates.push(resolved.replace(/\/$/, '') + '/index.md')
    }
    const matchedMd = mdCandidates.find((c) => mdRelSet.has(c))
    if (matchedMd) {
      if (subLinkBase) {
        return `${attr}=${quote}${subLinkBase}/${matchedMd}${quote}`
      }
      return `${attr}=${quote}#file-${slugify(matchedMd)}${quote}`
    }

    // 2) 命中其他资源（图片等）→ 绑定分享的 /asset 路径（受控）
    const absTarget = path.resolve(folderPath, resolved)
    try {
      const stat = fs.statSync(absTarget)
      if (stat.isFile() && !resolved.endsWith('.md')) {
        if (shareId) {
          const relInTarget = path.relative(folderPath, absTarget).split(path.sep).join('/')
          return `${attr}=${quote}${base}/${shareId}/asset/${relInTarget}${quote}`
        }
        const rel = path.relative(rootDir, absTarget).split(path.sep).join('/')
        return `${attr}=${quote}${base}/static/${rel}${quote}`
      }
    } catch {}

    return match
  })
}

/**
 * 渲染文件夹：递归收集所有 md 文件，按相对路径排序后拼接
 * 每个文件前插入带锚点的目录/文件分隔标题，聚合 headings，跳过超大文件，
 * 并把文件夹内的相对链接改写为同页锚点 / /static 资源路径
 */
function renderFolder(folderPath, maxFileSize, rootDir, base = '', subLinkBase = null) {
  try {
    const mdFiles = collectMdFiles(folderPath)
    const mdRelSet = new Set(mdFiles.map((f) => f.relativePath))

    const parts = []
    const allHeadings = []
    let firstRendered = true

    for (const file of mdFiles) {
      const result = renderFile(file.absolutePath, maxFileSize)
      const currentRelDir = file.relativePath.includes('/')
        ? file.relativePath.slice(0, file.relativePath.lastIndexOf('/'))
        : ''

      const anchorId = `file-${slugify(file.relativePath)}`

      if (result.oversized) {
        if (!firstRendered) parts.push('<hr>')
        parts.push(
          `<p class="file-separator" id="${anchorId}">📄 ${escapeHtml(file.relativePath)}</p>` +
            `<div class="error-message">文件过大，超过限制，无法渲染</div>`
        )
        firstRendered = false
        continue
      }

      const sep = `<p class="file-separator" id="${anchorId}">📄 ${escapeHtml(file.relativePath)}</p>`
      if (!firstRendered) parts.push('<hr>')
      parts.push(sep)
      firstRendered = false

      const rewritten = rewriteFolderLinks(
        result.html,
        currentRelDir,
        folderPath,
        mdRelSet,
        rootDir || path.dirname(folderPath),
        base,
        subLinkBase,
      )
      parts.push(rewritten)
      allHeadings.push(...result.headings)
    }

    if (parts.length === 0) {
      return {
        html: `<div class="error-message">该文件夹内没有可渲染的 Markdown 文件</div>`,
        headings: [],
        oversized: false,
      }
    }

    return {
      html: parts.join('\n'),
      headings: allHeadings,
      oversized: false,
    }
  } catch (err) {
    return {
      html: `<div class="error-message">读取文件夹失败: ${err.message}</div>`,
      headings: [],
      oversized: false,
    }
  }
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-|-$/g, '')
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 从 markdown 源码提取标题树
 */
function extractHeadings(markdown) {
  const headingRegex = /^(#{1,6})\s+(.+)$/gm
  const headings = []
  let match

  slugs.clear()

  while ((match = headingRegex.exec(markdown)) !== null) {
    const level = match[1].length
    const text = match[2].trim()
    const slug = slugify(text)
    let uniqueSlug = slug
    let n = 1
    while (slugs.has(uniqueSlug)) {
      uniqueSlug = `${slug}-${n++}`
    }
    slugs.set(uniqueSlug, true)

    headings.push({ level, text, id: uniqueSlug })
  }

  return headings
}

function formatSize(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + 'GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + 'MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + 'KB'
  return bytes + 'B'
}

module.exports = { render, renderFile, renderFolder, collectMdFiles, rewriteFolderLinks }