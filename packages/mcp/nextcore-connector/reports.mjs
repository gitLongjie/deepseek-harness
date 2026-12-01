/** NextCore report requests and the fields admitted to Harness chats. */

const CATEGORY = 'ward_round'

export class ReportError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.code = code
  }
}

function badResponse() {
  return new ReportError('response', 'NextCore returned an invalid report response. Check the gateway version and address.')
}

function unsigned(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badResponse()
  return value
}

function reportFields(value) {
  const row = requireObject(value)
  if (row.category !== CATEGORY || !['session_id', 'status', 'started_at'].every(key =>
    typeof row[key] === 'string' && row[key].trim())) throw badResponse()
  if (row.completed_at != null && typeof row.completed_at !== 'string') throw badResponse()
  return {
    session_id: row.session_id, status: row.status, started_at: row.started_at,
    completed_at: row.completed_at ?? null,
  }
}

/** Decode a bounded UTF-8 JSON request or response. */
export async function readJson(response, maxBytes) {
  if (!response.body) throw badResponse()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let body = ''
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) {
      throw new ReportError('size', 'The NextCore report response exceeds the configured byte limit.')
    }
    body += decoder.decode(chunk, { stream: true })
  }
  return JSON.parse(body + decoder.decode())
}

/** Resolve and validate administrator-owned connection configuration. */
export function resolveConfig(config) {
  const { baseUrl, organizationId, timeoutMs = 15_000, maxResponseBytes = 262_144 } = config ?? {}
  let url
  try {
    url = new URL(baseUrl)
  } catch (cause) {
    throw new ReportError('configuration', 'Set NEXTCORE_REPORTS_URL to the NextCore gateway URL.', { cause })
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    || url.username || url.password || url.search || url.hash) {
    throw new ReportError('configuration', 'Use a NextCore HTTPS URL without credentials, query or fragment. Loopback HTTP is supported for local testing.')
  }
  if (!unsigned(timeoutMs) || timeoutMs === 0 || timeoutMs > 2_147_483_647
    || !unsigned(maxResponseBytes) || maxResponseBytes === 0) {
    throw new ReportError('configuration', 'NextCore timeoutMs and maxResponseBytes must be positive integers within supported limits.')
  }
  if (organizationId != null && (typeof organizationId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(organizationId))) {
    throw new ReportError('configuration', 'NEXTCORE_REPORTS_ORG_ID must be a valid organization ID.')
  }
  return { baseUrl: url.href.replace(/\/+$/, ''), organizationId, timeoutMs, maxResponseBytes }
}

/** Create a report client that resolves the current credential for each read. */
export function createReportsClient(config, resolveToken) {
  async function get(path, signal) {
    const token = (await resolveToken())?.trim()
    if (!token || !/^[A-Za-z0-9._~-]+$/.test(token)) {
      throw new ReportError('credential', 'Set NEXTCORE_REPORTS_TOKEN to a valid NextCore admin access token in Harness credentials.')
    }
    const headers = { accept: 'application/json', authorization: `Bearer ${token}` }
    if (config.organizationId) headers['X-Admin-Org-Id'] = config.organizationId
    const deadline = AbortSignal.timeout(config.timeoutMs)
    const requestSignal = AbortSignal.any([signal, deadline])
    try {
      const response = await fetch(config.baseUrl + path, { headers, signal: requestSignal, redirect: 'manual' })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403) {
          throw new ReportError('authorization', 'NextCore denied report access. Check the account permissions or renew NEXTCORE_REPORTS_TOKEN.')
        }
        if (response.status === 404) {
          throw new ReportError('not_found', 'NextCore could not find this report or endpoint. Check the report ID, organization and gateway address.')
        }
        throw new ReportError('http', `NextCore report request failed (HTTP ${response.status}). Check the gateway address and service status.`)
      }
      try {
        return await readJson(response, config.maxResponseBytes)
      } catch (error) {
        if (!requestSignal.aborted && (error instanceof SyntaxError || error instanceof TypeError)) throw badResponse()
        throw error
      }
    } catch (error) {
      signal.throwIfAborted()
      if (deadline.aborted) {
        throw new ReportError('timeout', 'NextCore did not return the report data before the request timed out.')
      }
      if (error instanceof ReportError) throw error
      throw new ReportError('connection', 'Could not read reports from NextCore. Check the configured gateway and network connection.', { cause: error })
    }
  }

  return {
    async list(args, signal) {
      const { limit = 10, offset = 0 } = args
      if (!unsigned(limit) || limit < 1 || limit > 50 || !unsigned(offset)) {
        throw new ReportError('input', 'Report list limit must be between 1 and 50 and offset must be a nonnegative integer.')
      }
      const query = new URLSearchParams({ category: CATEGORY, limit: String(limit), offset: String(offset) })
      for (const key of ['patient_name', 'status', 'robot_id']) {
        const value = args[key]?.trim()
        if (value) query.set(key, value)
      }
      const page = requireObject(await get(`/admin/reports?${query}`, signal))
      if (!Array.isArray(page.items) || page.items.length > limit || !unsigned(page.total)
        || page.limit !== limit || page.offset !== offset) throw badResponse()
      return {
        items: page.items.map(row => {
          const fields = reportFields(row)
          for (const key of ['department', 'room', 'robot_id']) {
            if (row[key] != null && typeof row[key] !== 'string') throw badResponse()
            fields[key] = row[key] ?? null
          }
          return fields
        }),
        total: page.total, limit, offset,
      }
    },

    async detail(id, signal) {
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
      throw new ReportError('input', 'Provide a report session ID returned by mcp__nextcore__reports_list.')
      }
      const row = requireObject(await get(`/admin/reports/${id}`, signal))
      if (row.category !== CATEGORY || row.session_id !== id) {
        throw new ReportError('not_found', 'No matching ward-round report was returned for this session ID.')
      }
      const fields = reportFields(row)
      if (row.llm_report != null && typeof row.llm_report !== 'string') throw badResponse()
      if (row.llm_report?.trim()) return { ...fields, source: 'report', content: row.llm_report }
      if (row.summary != null && typeof row.summary !== 'object') throw badResponse()
      if (row.summary && Object.keys(row.summary).length > 0) {
        return { ...fields, source: 'summary', content: JSON.stringify(row.summary) }
      }
      return { ...fields, source: 'unavailable', content: null }
    },
  }
}
