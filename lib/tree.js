const fs = require('fs')
const path = require('path')

/**
 * 递归扫描目录生成文件树
 * shareTargets: 可选的 Set，包含所有允许访问的路径
 */
function buildTree(rootDir, maxFileSize, shareTargets) {
  const root = {
    name: path.basename(rootDir) || rootDir,
    path: '',
    type: 'folder',
    children: [],
  }

  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1
      if (!a.isDirectory() && b.isDirectory()) return 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.name === 'node_modules') continue

      const fullPath = path.join(rootDir, entry.name)
      const relativePath = entry.name

      if (entry.isDirectory()) {
        const child = buildSubTree(fullPath, relativePath, maxFileSize, shareTargets)
        if (child && child.children && child.children.length > 0) {
          if (!shareTargets || shareTargets.has(relativePath) || shareTargets.size === 0) {
            child.shared = true
          }
          root.children.push(child)
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const stat = fs.statSync(fullPath)
        const oversized = maxFileSize !== Infinity && stat.size > maxFileSize
        const shared = !shareTargets || shareTargets.size === 0 || shareTargets.has(relativePath)
        root.children.push({
          name: entry.name,
          path: relativePath,
          type: 'file',
          size: stat.size,
          oversized,
          shared,
        })
      }
    }
  } catch (err) {
    console.error(`[tree] 扫描目录失败:`, err.message)
  }

  return root
}

function buildSubTree(dirPath, relativePath, maxFileSize, shareTargets) {
  const name = path.basename(dirPath)
  const node = {
    name,
    path: relativePath,
    type: 'folder',
    children: [],
  }

  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1
      if (!a.isDirectory() && b.isDirectory()) return 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue

      const fullPath = path.join(dirPath, entry.name)
      const childRelativePath = relativePath + '/' + entry.name

      if (entry.isDirectory()) {
        const child = buildSubTree(fullPath, childRelativePath, maxFileSize, shareTargets)
        if (child && child.children && child.children.length > 0) {
          if (!shareTargets || shareTargets.has(childRelativePath) || shareTargets.size === 0) {
            child.shared = true
          }
          node.children.push(child)
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const stat = fs.statSync(fullPath)
        const oversized = maxFileSize !== Infinity && stat.size > maxFileSize
        const shared = !shareTargets || shareTargets.size === 0 || shareTargets.has(childRelativePath)
        node.children.push({
          name: entry.name,
          path: childRelativePath,
          type: 'file',
          size: stat.size,
          oversized,
          shared,
        })
      }
    }
  } catch (err) {
    console.error(`[tree] 扫描子目录失败 ${dirPath}:`, err.message)
  }

  return node
}

module.exports = { buildTree }