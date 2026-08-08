# mdshare

Markdown 文件 Web 分享工具。扫描指定目录下的 `.md` 文件，渲染为 HTML 并通过 HTTP 提供访问，支持生成带 slug 的分享链接、密码保护、文件夹深层链接、实时文件变更推送（WebSocket）等功能。

## 功能特性

- 自动扫描内容目录，为 `.md` 文件与含 `.md` 的文件夹生成分享链接
- 中文文件名自动转拼音生成 URL slug
- 分享链接支持密码保护（SHA-256 token 校验）
- 文件夹分享支持深层链接，可直达子目录 / 子文件
- 图片分享直接内联，普通文件提供下载页
- 管理界面（文件树浏览 + 内容预览 + 实时刷新）
- KaTeX 数学公式、highlight.js 代码高亮、目录生成
- 配置文件热重载，文件变更通过 Socket.IO 实时推送

## 技术栈

- 运行时：Node.js（CommonJS）
- Web 框架：Express 4
- 实时通信：Socket.IO
- Markdown 渲染：markdown-it（anchor / texmath / toc 插件）
- 数学公式：KaTeX；代码高亮：highlight.js
- 文件监听：chokidar；中文 slug：pinyin
- 配置格式：YAML（js-yaml）

## 快速开始

```bash
npm install
npm start        # 等价于 node server.js
```

默认读取根目录 `mdshare.yaml`，监听 `port` 指定的端口，扫描 `dir` 目录生成分享。

### 命令行参数

| 参数 | 缩写 | 说明 |
|------|------|------|
| `--dir` | `-d` | 内容根目录（覆盖配置的 `dir`） |
| `--port` | `-p` | 监听端口（覆盖配置的 `port`） |
| `--config` | `-c` | 配置文件路径（默认 `./mdshare.yaml`） |
| `--max-size` | `-m` | 单文件大小上限（如 `50MB`，`0` 表示不限制） |
| `--watch` | `-w` | 文件监听开关（仅值为字面量 `false` 时关闭，即 `--watch false`） |

## 配置文件

```yaml
port: 10086          # 监听端口
dir: ./docs          # 内容根目录
maxFileSize: 50MB    # 单文件大小上限
publicUrl: https://share.example.com  # 对外公开 URL（用于生成分享链接，pathname 部分作为反代前缀）
shares:              # 显式分享配置
  - target: 01-简介.md        # 相对于 dir 的文件/文件夹路径
    slug: 01--jian-jie
    password: ""              # 可选，设置后需密码访问
    isFolder: true            # 可选，文件夹分享
```

### 自动分享机制

- 未在 `shares` 中显式配置的根目录顶层 `.md` 文件、含 `.md` 的文件夹，会自动生成无密码分享并写回配置文件
- 需要密码等属性的分享必须显式写入 `shares`；手动删除自动分享条目无效，重启后会重新生成
- 程序会以 `yaml.dump` 整篇重写配置文件，**文件中的注释会丢失**
- 分享 ID 由 `sha256(target + slug)` 取前 8 位十六进制确定，修改 target 或 slug 会使旧分享链接失效

## API 与路由

| 路由 | 说明 |
|------|------|
| `GET /api/tree` | 返回内容目录文件树 JSON |
| `GET /api/content?path=<相对路径>` | 渲染指定 `.md` 文件或文件夹为 HTML |
| `GET /api/shares` | 返回分享列表 |
| `POST /api/verify-share-password` | 验证分享密码，返回访问 token |
| `GET /:id/:slug`（或 `/share/:id/:slug`） | 分享链接访问，支持文件夹深层链接 |
| `GET /:id/asset/*` | 受控资源访问（图片等，绑定分享授权） |

## 项目结构

```
server.js            # 入口，Express + Socket.IO 服务，路由定义
lib/
  config.js          # 配置加载、热重载、自动分享生成
  renderer.js        # Markdown → HTML 渲染，文件夹渲染，链接改写
  tree.js            # 递归扫描目录生成文件树 JSON
  watcher.js         # chokidar 监听 .md 变更，通过 Socket.IO 推送事件
  slug.js            # URL slug 生成（中文转拼音）
public/
  index.html         # 管理界面（文件树浏览 + 内容预览）
  share.html         # 密码验证页面
  app.js             # 前端逻辑（文件树交互、Socket.IO 客户端）
  style.css          # 样式
  table-enhancer.js  # 表格增强脚本（分享页使用）
  line-compare.js    # 行对比工具
mdshare.yaml         # 配置文件
```

## 安全设计

- 所有文件访问均通过 `path.resolve` + 前缀校验，防止路径遍历
- 分享密码通过 SHA-256 哈希生成 token 校验
- 配置了分享时，`/api/content` 仅允许访问已配置的 target，全局 `/static` 关闭，资源一律走 `/<id>/asset/` 受控路径
- 文件夹分享的深层链接与资源访问同样受路径检查保护

## 开发说明

- 无构建步骤、无测试与 lint，修改后直接重启 `node server.js` 手工验证
- 前端 `public/` 通过 `express.static` 直接提供
- 监听事件：`file-changed` / `file-added` / `file-removed`（.md 变更，300ms 防抖）、`shares-updated`（配置热重载）