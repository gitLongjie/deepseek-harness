/** Labels for the connector directory and NextCore account dialog. */
export const connectorsLocale = 'settings.connectors'

export const connectorsEn = {
  nav: 'Connectors', nextcore: 'NextCore', username: 'Account', password: 'Password',
  directory: 'Connector directory', linked: 'Connected', search: 'Search connectors', add: 'Add', close: 'Close',
  manage: 'Manage', select: 'Select', category: 'Healthcare',
  nextcoreDescription: 'Find ward-round reports and summarize follow-up items in chat.',
  emptySearch: 'No matching connectors.', emptyLinked: 'No connected accounts.', loading: 'Loading connectors',
  connect: 'Connect', reconnect: 'Sign in again', disconnect: 'Disconnect', retry: 'Retry',
  geo: '深度云海 publishing', geoCategory: 'Publishing',
  geoDescription: 'Publish articles to 深度云海 sites from chat.',
  geoSaveFailed: 'The deployment did not accept this account. Try again.',
  connected: 'Connected', disconnected: 'Disconnected', expired: 'Sign-in expired', disabled: 'NextCore connector is unavailable in this profile.',
  authentication: 'Check the NextCore account and password.', passwordChange: 'Change the account password in NextCore and try again.',
  rateLimit: 'Too many sign-in attempts. Wait and try again.', input: 'Enter a valid account and password.',
  unavailable: 'Could not reach the NextCore connector. Try again.', storage: 'Could not update the saved connection. Try again.',
}
export const connectorsZh: Record<keyof typeof connectorsEn, string> = {
  nav: '连接器', nextcore: 'NextCore', username: '账号', password: '密码',
  directory: '连接广场', linked: '已连接的', search: '搜索连接器', add: '添加', close: '关闭',
  manage: '管理', select: '选择', category: '医疗业务',
  nextcoreDescription: '查找查房报告，在聊天中总结报告并整理随访事项。',
  emptySearch: '没有匹配的连接器', emptyLinked: '暂无已连接账号', loading: '正在加载连接器',
  connect: '连接', reconnect: '重新登录', disconnect: '断开连接', retry: '重试',
  geo: '深度云海发布', geoCategory: '内容发布',
  geoDescription: '在聊天里把文章发布到深度云海站点',
  geoSaveFailed: '未能保存这个账号，请重试',
  connected: '已连接', disconnected: '未连接', expired: '登录已过期', disabled: '当前配置未启用 NextCore 连接器',
  authentication: '请检查 NextCore 账号和密码', passwordChange: '请先在 NextCore 修改账号密码，再重试',
  rateLimit: '登录尝试过多，请稍后重试', input: '请输入有效的账号和密码',
  unavailable: '暂时无法访问 NextCore 连接器，请重试', storage: '无法更新保存的连接，请重试',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Account connection controls and state labels. */
    'settings.connectors': keyof typeof connectorsEn
  }
}
