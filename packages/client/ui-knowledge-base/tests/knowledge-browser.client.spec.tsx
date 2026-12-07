// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { contextMenuHook, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { KnowledgeDocumentRow } from '../src/client/contract/slots.ts'
import type { KnowledgeBrowserProps } from '../src/client/KnowledgeBrowser.tsx'
import { KnowledgeComposerLabel } from '../src/client/KnowledgeComposerLabel.tsx'
import { KnowledgeBrowser } from '../src/client/KnowledgeBrowser.tsx'
import { KnowledgeLibrary } from '../src/client/KnowledgeLibrary.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

// The seat's key domain is knowledge ∪ common; the stub mirrors the real
// lookup chain (namespace, then common vocabulary, then the key).
const t: KnowledgeBrowserProps['t'] = makeTranslate(zh, commonZh)

const unusedHook = (): never => { throw new Error('knowledge fixture does not read framework hooks') }

const frameworkHooks = {
  usePanelInfo: unusedHook,
  useRemoteAccess: unusedHook,
  useSessions: unusedHook,
  useSessionStatus: unusedHook,
  useSessionRetainInfo: unusedHook,
  useSessionAccess: unusedHook,
  useWorkspaces: unusedHook,
  useWorkspaceAccess: unusedHook,
  useResource: unusedHook,
}

const sessionHooks: Omit<ComponentProps<typeof KnowledgeComposerLabel>, 'useView' | 't' | 'sessionId'> = {
  ...frameworkHooks,
  useSession: unusedHook,
  useProjection: unusedHook,
  useAccess: unusedHook,
  useConversation: unusedHook,
  useInput: unusedHook,
  useChat: unusedHook,
  useTrajectory: unusedHook,
  useContextMenu: unusedHook,
  inputActions: {
    insertQuote: () => false,
    captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
    insertText: () => false,
    setDraft: () => {},
    persistDraft: () => {},
    addAttachments: () => false,
    removeAttachment: () => {},
    pruneAttachments: () => {},
    submit: () => {},
  },
}

const DOCS: readonly KnowledgeDocumentRow[] = [
  { id: 'doc-1', title: '使用指南.docx', kind: 'file', fileType: 'docx', updatedAt: '2026-09-05T07:20:17+08:00' },
  { id: 'doc-2', title: '架构总览', kind: 'url', updatedAt: '2026-09-01T00:00:00+08:00' },
]

/** The first page of doc-1's content, as the reader reads it. */
const CONTENT = {
  id: 'doc-1',
  title: '使用指南.docx',
  summary: '产品安装与配置',
  chunks: [
    { index: 1, content: '第一步：解压安装包。' },
    { index: 2, content: '第二步：运行安装程序。' },
  ],
  total: 3,
  page: 1,
  pageSize: 2,
}

function mount(overrides: Partial<KnowledgeBrowserProps> = {}) {
  const props: KnowledgeBrowserProps = {
    base: { id: 'kb-1', name: '产品文档' },
    listDocuments: vi.fn(async () => ({ documents: DOCS, total: DOCS.length })),
    readDocument: vi.fn(async () => CONTENT),
    onUpload: vi.fn(async () => {}),
    onAsk: vi.fn(),
    onClose: vi.fn(),
    t,
    ...overrides,
  }
  render(<KnowledgeBrowser {...props} />)
  return {
    props,
    listDocuments: props.listDocuments as ReturnType<typeof vi.fn>,
    readDocument: props.readDocument as ReturnType<typeof vi.fn>,
    onAsk: props.onAsk as ReturnType<typeof vi.fn>,
    onClose: props.onClose as ReturnType<typeof vi.fn>,
  }
}

describe('KnowledgeBrowser', () => {
  it('renders the header, column labels, and one row per document', async () => {
    const b = mount()
    expect(screen.getByText('产品文档')).toBeTruthy()
    expect(screen.getByText('名称')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    expect(screen.getByText('架构总览')).toBeTruthy()
    expect(screen.getByText('DOCX')).toBeTruthy()
    expect(screen.getByText('网页')).toBeTruthy()
    expect(screen.getByText('9/5')).toBeTruthy()
    expect(b.listDocuments).toHaveBeenCalledWith('kb-1', '')
  })

  it('filters through the backend keyword and recovers on clear', async () => {
    const b = mount()
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '搜索知识库' }))
    const input = screen.getByPlaceholderText('搜索文档…')
    fireEvent.change(input, { target: { value: '指南' } })
    await waitFor(() => {
      expect(b.listDocuments).toHaveBeenLastCalledWith('kb-1', '指南')
    })

    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => {
      expect(b.listDocuments).toHaveBeenLastCalledWith('kb-1', '')
    })
    expect(screen.getByText('使用指南.docx')).toBeTruthy()
  })

  it('shows the retry state on a failed read and reloads on retry', async () => {
    const listDocuments = vi.fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ documents: DOCS, total: DOCS.length })
    mount({ listDocuments })
    await waitFor(() => {
      expect(screen.getByText('down')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    expect(listDocuments).toHaveBeenCalledTimes(2)
  })

  it('shows the loading and empty states', () => {
    mount({ listDocuments: () => new Promise(() => {}) })
    expect(screen.getByText('正在加载知识库…')).toBeTruthy()
  })

  it('shows the empty state', async () => {
    mount({ listDocuments: vi.fn(async () => ({ documents: [], total: 0 })) })
    await waitFor(() => {
      expect(screen.getByText('暂无文档')).toBeTruthy()
    })
  })

  it('asks through the header action and returns through the back action', () => {
    const b = mount({ listDocuments: () => new Promise(() => {}) })
    expect(screen.getByText('回答使用「产品文档」')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(b.onAsk).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(b.onClose).toHaveBeenCalledOnce()
  })

  it('double-clicking a row opens the document reader with its content', async () => {
    const b = mount()
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    fireEvent.doubleClick(screen.getByText('使用指南.docx'))
    await waitFor(() => {
      expect(screen.getByText('第一步：解压安装包。')).toBeTruthy()
    })
    expect(screen.getByText('第二步：运行安装程序。')).toBeTruthy()
    expect(screen.getByText('产品安装与配置')).toBeTruthy()
    expect(screen.getByText('第 1/2 页')).toBeTruthy()
    expect(b.readDocument).toHaveBeenCalledWith('doc-1', 1)

    // Back returns to the table.
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await waitFor(() => {
      expect(screen.getByText('架构总览')).toBeTruthy()
    })
  })

  it('renders embedded document images and leaves other markers as text', async () => {
    const src = 'data:image/png;base64,aaaa'
    mount({
      readDocument: vi.fn(async () => ({
        ...CONTENT,
        chunks: [
          { index: 1, content: `前言[[dsh-image:${src}]]\n[[dsh-image:data:image/png;base64,bbbb]]` },
          { index: 2, content: `[[dsh-image:${src}]]说明 [[dsh-image:https://evil.example/a.png]]` },
        ],
      })),
    })
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    fireEvent.doubleClick(screen.getByText('使用指南.docx'))
    await waitFor(() => {
      expect(screen.getAllByRole('img', { name: '文档中的图片' })).toHaveLength(3)
    })
    const images = screen.getAllByRole('img', { name: '文档中的图片' })
    expect(images[0]?.getAttribute('src')).toBe(src)
    expect(images[1]?.getAttribute('src')).toBe('data:image/png;base64,bbbb')
    expect(images[2]?.getAttribute('src')).toBe(src)
    expect(screen.getByText(/前言/)).toBeTruthy()
    expect(screen.getByText(/说明/)).toBeTruthy()
    expect(screen.getByText(/evil\.example/)).toBeTruthy()
  })

  it('pages the reader through the document', async () => {
    const readDocument = vi.fn()
      .mockResolvedValueOnce(CONTENT)
      .mockResolvedValueOnce({ ...CONTENT, chunks: [{ index: 3, content: '第三步：完成。' }], page: 2 })
      .mockResolvedValue(CONTENT)
    mount({ readDocument })
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    fireEvent.doubleClick(screen.getByText('使用指南.docx'))
    await waitFor(() => {
      expect(screen.getByText('第 1/2 页')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await waitFor(() => {
      expect(screen.getByText('第三步：完成。')).toBeTruthy()
    })
    expect(readDocument).toHaveBeenLastCalledWith('doc-1', 2)

    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    await waitFor(() => {
      expect(screen.getByText('第一步：解压安装包。')).toBeTruthy()
    })
  })

  it('shows the reader retry state on a failed page read and recovers', async () => {
    const readDocument = vi.fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(CONTENT)
    mount({ readDocument })
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    fireEvent.doubleClick(screen.getByText('使用指南.docx'))
    await waitFor(() => {
      expect(screen.getByText('down')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(screen.getByText('第一步：解压安装包。')).toBeTruthy()
    })
  })

  it('links the original source for web-page entries', async () => {
    mount({ readDocument: vi.fn(async () => ({ ...CONTENT, sourceUrl: 'https://example.com/page' })) })
    await waitFor(() => {
      expect(screen.getByText('架构总览')).toBeTruthy()
    })
    fireEvent.doubleClick(screen.getByText('架构总览'))
    await waitFor(() => {
      expect(screen.getByText('查看来源').getAttribute('href')).toBe('https://example.com/page')
    })
  })

  it('uploads the picked file and keeps the list title when the read returns the id', async () => {
    const onUpload = vi.fn(async () => {})
    const b = mount({
      onUpload,
      readDocument: vi.fn(async () => ({ ...CONTENT, title: 'doc-1' })),
    })
    await waitFor(() => {
      expect(screen.getByText('使用指南.docx')).toBeTruthy()
    })
    const input = screen.getByLabelText('上传文档')
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => {
      expect(onUpload).toHaveBeenCalledOnce()
    })
    expect(onUpload).toHaveBeenCalledWith({ fileName: 'note.txt', dataBase64: btoa('hello') })
    await waitFor(() => {
      expect(b.listDocuments).toHaveBeenCalledTimes(2)
    })

    fireEvent.doubleClick(screen.getByText('使用指南.docx'))
    await waitFor(() => {
      expect(screen.getByText('第一步：解压安装包。')).toBeTruthy()
    })
    expect(screen.getByText('使用指南.docx')).toBeTruthy()
    expect(screen.queryByText('doc-1')).toBeNull()
  })
})

describe('KnowledgeLibrary', () => {
  it('shows the wire failure and keeps the console link', async () => {
    const failure = Object.assign(
      new Error('未配置 IMA 凭证。请打开 https://ima.qq.com/agent-interface 获取。'),
      { webUiUrl: 'https://ima.qq.com/agent-interface' },
    )
    render(
      <KnowledgeLibrary
        {...frameworkHooks}
        useView={select => select({
          open: false, base: undefined, pendingAnswer: undefined,
          answers: {}, renaming: undefined, deleting: undefined,
        })}
        load={() => Promise.reject(failure)}
        listDocuments={vi.fn()}
        readDocument={vi.fn()}
        uploadDocument={vi.fn(async () => {})}
        createBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
        renameBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
        cancelRename={vi.fn()}
        deleteBase={vi.fn(async () => ({ id: 'kb-1' }))}
        cancelDelete={vi.fn()}
        useContextMenu={contextMenuHook()}
        useContextMenuTarget={select => select(null)}
        openBaseMenu={vi.fn()}
        startSession={vi.fn()}
        closeBase={vi.fn()}
        openBase={vi.fn()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'https://ima.qq.com/agent-interface' })).toBeTruthy()
    })
    expect(screen.getByRole('link', { name: '管理知识库' }).getAttribute('href')).toBe('https://ima.qq.com/agent-interface')
  })
})


it('creates a knowledge base and opens it', async () => {
  const openBase = vi.fn()
  const createBase = vi.fn(async () => ({ id: 'kb-2', name: '新库' }))
  render(
    <KnowledgeLibrary
      {...frameworkHooks}
      useView={select => select({
        open: true, base: undefined, pendingAnswer: undefined,
        answers: {}, renaming: undefined, deleting: undefined,
      })}
      load={async () => ({ bases: [{ id: 'kb-1', name: '产品文档' }], webUiUrl: null })}
      listDocuments={vi.fn()}
      readDocument={vi.fn()}
      uploadDocument={vi.fn(async () => {})}
      createBase={createBase}
      renameBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
      cancelRename={vi.fn()}
      deleteBase={vi.fn(async () => ({ id: 'kb-1' }))}
      cancelDelete={vi.fn()}
      useContextMenu={contextMenuHook()}
      useContextMenuTarget={select => select(null)}
      openBaseMenu={vi.fn()}
      startSession={vi.fn()}
      closeBase={vi.fn()}
      openBase={openBase}
      t={t}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: '新建知识库' }))
  fireEvent.change(screen.getByLabelText('知识库名称'), { target: { value: '  ' } })
  fireEvent.click(screen.getByRole('button', { name: '创建' }))
  expect(screen.getByText('名称需要 1 到 25 个字')).toBeTruthy()
  expect(createBase).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText('知识库名称'), { target: { value: ' 新库 ' } })
  fireEvent.change(screen.getByLabelText('简介'), { target: { value: '说明' } })
  fireEvent.click(screen.getByRole('button', { name: '创建' }))
  await waitFor(() => {
    expect(createBase).toHaveBeenCalledWith({ name: '新库', description: '说明' })
  })
  expect(openBase).toHaveBeenCalledWith({ id: 'kb-2', name: '新库' })
  expect(screen.getByText('新库')).toBeTruthy()
})

it('renames the open base from the row editor', async () => {
  const renameBase = vi.fn(async () => ({ id: 'kb-1', name: '新名称' }))
  const cancelRename = vi.fn()
  const openBase = vi.fn()
  const openBaseMenu = vi.fn()
  const opened: unknown[] = []
  const { rerender } = render(
    <KnowledgeLibrary
      {...frameworkHooks}
      useView={select => select({ open: true, base: { id: 'kb-1', name: '产品文档' }, pendingAnswer: undefined, answers: {}, renaming: undefined, deleting: undefined })}
      useContextMenu={contextMenuHook((target) => { opened.push(target) })}
      useContextMenuTarget={select => select(null)}
      openBaseMenu={openBaseMenu}
      load={async () => ({ bases: [{ id: 'kb-1', name: '产品文档' }], webUiUrl: null })}
      listDocuments={vi.fn(async () => ({ documents: [], total: 0 }))}
      readDocument={vi.fn(async () => ({ id: 'doc-1', title: '指南', chunks: [], total: 0, page: 1, pageSize: 1 }))}
      uploadDocument={vi.fn(async () => {})}
      createBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
      renameBase={renameBase}
      cancelRename={cancelRename}
      deleteBase={vi.fn(async () => ({ id: 'kb-1' }))}
      cancelDelete={vi.fn()}
      startSession={vi.fn()}
      closeBase={vi.fn()}
      openBase={openBase}
      t={t}
    />,
  )
  const row = await screen.findByRole('button', { name: '浏览“产品文档”的文档' })
  fireEvent.contextMenu(row)
  expect(opened).toEqual([{ kind: 'knowledgeBase', value: { id: 'kb-1', name: '产品文档' } }])
  fireEvent.click(screen.getByRole('button', { name: '“产品文档”的更多操作' }))
  expect(openBaseMenu).toHaveBeenCalledWith('kb-1', '产品文档', expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }))

  rerender(
    <KnowledgeLibrary
      {...frameworkHooks}
      useView={select => select({
        open: true,
        base: { id: 'kb-1', name: '产品文档' },
        pendingAnswer: undefined,
        answers: {},
        renaming: { id: 'kb-1', name: '产品文档' },
        deleting: undefined,
      })}
      useContextMenu={contextMenuHook()}
      useContextMenuTarget={select => select(null)}
      openBaseMenu={vi.fn()}
      load={async () => ({ bases: [{ id: 'kb-1', name: '产品文档' }], webUiUrl: null })}
      listDocuments={vi.fn(async () => ({ documents: [], total: 0 }))}
      readDocument={vi.fn(async () => ({ id: 'doc-1', title: '指南', chunks: [], total: 0, page: 1, pageSize: 1 }))}
      uploadDocument={vi.fn(async () => {})}
      createBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
      renameBase={renameBase}
      cancelRename={cancelRename}
      deleteBase={vi.fn(async () => ({ id: 'kb-1' }))}
      cancelDelete={vi.fn()}
      startSession={vi.fn()}
      closeBase={vi.fn()}
      openBase={openBase}
      t={t}
    />,
  )
  fireEvent.change(screen.getByLabelText('知识库名称'), { target: { value: '  ' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(screen.getByText('名称需要 1 到 25 个字')).toBeTruthy()
  expect(renameBase).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText('知识库名称'), { target: { value: ' 新名称 ' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => {
    expect(renameBase).toHaveBeenCalledWith({ id: 'kb-1', name: '新名称', currentName: '产品文档' })
  })
  expect(openBase).toHaveBeenCalledWith({ id: 'kb-1', name: '新名称' })
  expect(cancelRename).toHaveBeenCalled()
})

it('deletes the open base only after the row confirmation', async () => {
  const deleteBase = vi.fn(async () => ({ id: 'kb-1' }))
  const cancelDelete = vi.fn()
  const closeBase = vi.fn()
  render(
    <KnowledgeLibrary
      {...frameworkHooks}
      useView={select => select({
        open: true,
        base: { id: 'kb-1', name: '产品文档' },
        pendingAnswer: undefined,
        answers: {},
        renaming: undefined,
        deleting: { id: 'kb-1', name: '产品文档' },
      })}
      useContextMenu={contextMenuHook()}
      useContextMenuTarget={select => select(null)}
      openBaseMenu={vi.fn()}
      load={async () => ({ bases: [{ id: 'kb-1', name: '产品文档' }], webUiUrl: null })}
      listDocuments={vi.fn(async () => ({ documents: [], total: 0 }))}
      readDocument={vi.fn(async () => ({ id: 'doc-1', title: '指南', chunks: [], total: 0, page: 1, pageSize: 1 }))}
      uploadDocument={vi.fn(async () => {})}
      createBase={vi.fn(async () => ({ id: 'kb-2', name: '新库' }))}
      renameBase={vi.fn(async () => ({ id: 'kb-1', name: '新名称' }))}
      cancelRename={vi.fn()}
      deleteBase={deleteBase}
      cancelDelete={cancelDelete}
      startSession={vi.fn()}
      closeBase={closeBase}
      openBase={vi.fn()}
      t={t}
    />,
  )
  expect(await screen.findByText('删除「产品文档」？删除后无法恢复')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(cancelDelete).toHaveBeenCalledOnce()
  expect(deleteBase).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: '删除' }))
  await waitFor(() => {
    expect(deleteBase).toHaveBeenCalledWith({ id: 'kb-1', currentName: '产品文档' })
  })
  expect(closeBase).toHaveBeenCalledOnce()
  expect(cancelDelete).toHaveBeenCalledTimes(2)
})

describe('KnowledgeComposerLabel', () => {
  it('shows the bound knowledge base and opens the @ picker to switch it', () => {
    const state = {
      open: false,
      base: undefined,
      pendingAnswer: undefined,
      answers: { 's-1': { id: 'kb-1', name: '产品文档' } },
      renaming: undefined,
      deleting: undefined,
    }
    const span = { start: 0, end: 0, draftRev: 0 }
    const captureInsertion = vi.fn(() => span)
    const insertText = vi.fn(() => true)
    render(
      <KnowledgeComposerLabel
        {...sessionHooks}
        sessionId={'s-1' as SessionId}
        useView={select => select(state)}
        inputActions={{ ...sessionHooks.inputActions, captureInsertion, insertText }}
        t={t}
      />,
    )
    const button = screen.getByRole('button', { name: '切换知识库：产品文档' })
    // The press keeps composer focus: mousedown is swallowed before the click opens the picker.
    fireEvent.mouseDown(button)
    fireEvent.click(button)
    expect(captureInsertion).toHaveBeenCalledOnce()
    expect(insertText).toHaveBeenCalledWith('@', span)
  })

  it('offers the knowledge picker when the session has no bound base', () => {
    const state = { open: false, base: undefined, pendingAnswer: undefined, answers: {}, renaming: undefined, deleting: undefined }
    render(
      <KnowledgeComposerLabel
        {...sessionHooks}
        sessionId={'s-1' as SessionId}
        useView={select => select(state)}
        t={t}
      />,
    )
    expect(screen.getByRole('button', { name: '选择知识库' })).toBeTruthy()
  })
})
