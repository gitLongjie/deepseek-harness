/**
 * Read a public Doubao share page and print the conversation as Markdown.
 *
 * The share payload is embedded in a `mergeLoaderData` script attribute.
 * `user_type` 1 is the user and 2 is Doubao. `content_type` 9999 stores a
 * JSON array of blocks; text lives on `text_block.text`.
 *
 * Usage: node fetch-doubao-thread.mjs <https://www.doubao.com/thread/...>
 */

const url = process.argv[2]
if (!url || !/^https:\/\/([a-z0-9-]+\.)?doubao\.com\/thread\/[^/?#]+/i.test(url)) {
  console.error('需要一条豆包分享链接，例如 https://www.doubao.com/thread/<id>')
  process.exit(1)
}

const response = await fetch(url, {
  headers: {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'accept-language': 'zh-CN,zh;q=0.9',
  },
  redirect: 'follow',
})
if (!response.ok) {
  console.error(`页面返回 ${response.status}，没有读到分享内容`)
  process.exit(1)
}
const html = await response.text()

const snapshot = findShareData(html)
if (!snapshot) {
  console.error('页面里没有 message_snapshot。分享可能已失效，或页面结构变了。')
  process.exit(1)
}

const info = snapshot.share_info ?? {}
const messages = snapshot.message_snapshot?.message_list
if (!Array.isArray(messages) || messages.length === 0) {
  console.error('分享里没有对话消息')
  process.exit(1)
}

const title = info.share_name || '豆包分享'
const lines = [
  `# ${title}`,
  '',
  `- 来源：豆包`,
  `- 链接：${url}`,
]
if (info.share_time) lines.push(`- 分享时间：${formatTime(info.share_time)}`)
lines.push('')

for (const message of messages) {
  const body = textFromContent(message.content) || message.brief || ''
  if (!body.trim()) continue
  lines.push(`## ${roleName(message.user_type)}`, '', body.trim(), '')
}

process.stdout.write(`${lines.join('\n').trim()}\n`)

/**
 * @param {string} page
 * @returns {Record<string, unknown> | null}
 */
function findShareData(page) {
  const pattern = /data-fn-args=(["'])([\s\S]*?)\1/g
  let match = pattern.exec(page)
  while (match) {
    const found = walk(decodeHtml(match[2]), 0)
    if (found) return found
    match = pattern.exec(page)
  }
  return null
}

/**
 * @param {unknown} value
 * @param {number} depth
 * @returns {Record<string, unknown> | null}
 */
function walk(value, depth) {
  if (value == null || depth > 8) return null
  if (typeof value === 'string') {
    if (!value.includes('message_snapshot')) return null
    try {
      return walk(JSON.parse(value), depth + 1)
    } catch (error) {
      // Some copies of the payload are escaped once more and are not JSON yet.
      void error
      return null
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = walk(item, depth + 1)
      if (found) return found
    }
    return null
  }
  if (typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value)
    if (record.message_snapshot && record.share_info) return record
    for (const item of Object.values(record)) {
      const found = walk(item, depth + 1)
      if (found) return found
    }
  }
  return null
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function textFromContent(content) {
  if (typeof content !== 'string' || content.length === 0) return ''
  let parsed
  try {
    parsed = JSON.parse(content)
  } catch (error) {
    // Plain-text messages are not JSON. Keep the original string.
    void error
    return content
  }
  if (typeof parsed === 'string') return parsed
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string') {
    return parsed.text
  }
  if (!Array.isArray(parsed)) return ''
  const parts = []
  for (const block of parsed) {
    const body = block?.content ?? {}
    if (typeof body.text_block?.text === 'string') parts.push(body.text_block.text)
    const search = body.search_query_result_block
    if (search && typeof search.summary === 'string') {
      const queries = Array.isArray(search.queries) ? search.queries.filter((item) => typeof item === 'string') : []
      parts.push(queries.length > 0 ? `${search.summary}\n关键词：${queries.join('、')}` : search.summary)
    }
  }
  return parts.join('\n\n')
}

/**
 * @param {unknown} userType
 * @returns {string}
 */
function roleName(userType) {
  if (userType === 1) return '用户'
  if (userType === 2) return '豆包'
  return `角色 ${String(userType)}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatTime(value) {
  const ms = Number(value)
  if (!Number.isFinite(ms)) return String(value)
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Asia/Shanghai',
  }).format(new Date(ms))
}

/**
 * @param {string} value
 * @returns {string}
 */
function decodeHtml(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
