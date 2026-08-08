const { pinyin } = require('pinyin')

/**
 * 生成 URL slug
 * 优先级：自定义 slug（非空）> 拼音 > 文件名
 */
function generateSlug(fileName, customSlug) {
  if (customSlug && customSlug.trim()) {
    return customSlug.trim()
  }

  const name = fileName.replace(/\.md$/i, '')

  // 检查是否含中文
  if (/[\u4e00-\u9fff]/.test(name)) {
    const result = pinyin(name, { style: pinyin.STYLE_NORMAL })
    return result
      .flat()
      .join('-')
      .replace(/\s+/g, '-')
      .toLowerCase()
  }

  return name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

module.exports = { generateSlug }