const chokidar = require('chokidar')

let watcher = null

/**
 * 监听根目录的 .md 文件变更
 * 通过 socket.io 推送变更事件到前端
 */
function initWatcher(rootDir, io) {
  if (watcher) {
    watcher.close()
  }

  watcher = chokidar.watch('**/*.md', {
    cwd: rootDir,
    ignored: /(^|[/\\])\./,
    persistent: true,
    ignoreInitial: true,
  })

  let changeTimer = null

  watcher.on('change', (filePath) => {
    if (changeTimer) clearTimeout(changeTimer)
    changeTimer = setTimeout(() => {
      console.log(`[watcher] 文件变更: ${filePath}`)
      io.emit('file-changed', { path: filePath })
    }, 300)
  })

  let addTimer = null

  watcher.on('add', (filePath) => {
    if (addTimer) clearTimeout(addTimer)
    addTimer = setTimeout(() => {
      console.log(`[watcher] 文件新增: ${filePath}`)
      io.emit('file-added', { path: filePath })
    }, 300)
  })

  let removeTimer = null

  watcher.on('unlink', (filePath) => {
    if (removeTimer) clearTimeout(removeTimer)
    removeTimer = setTimeout(() => {
      console.log(`[watcher] 文件删除: ${filePath}`)
      io.emit('file-removed', { path: filePath })
    }, 300)
  })

  watcher.on('error', (err) => {
    console.error(`[watcher] 监听错误:`, err.message)
  })

  console.log(`[watcher] 开始监听: ${rootDir}`)
}

function destroy() {
  if (watcher) watcher.close()
}

module.exports = { initWatcher, destroy }