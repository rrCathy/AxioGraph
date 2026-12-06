import { useState, useEffect, useMemo } from 'react'
import { getNodeDetail, updateNode, deleteNode, getGraph, translateText, setNodeTags, getTagList, aiReviewNode, listRelationTargets, createEdge, deleteEdge } from '../services/api'
import { useAppStore } from '../stores/appStore'
import type { NodeDetail as INodeDetail, TagPair, RelationTarget } from '../types'
import MathContent from './MathContent'
import { useI18n } from '../i18n/useI18n'
import Button from './ui/Button'
import ConfirmDialog from './ui/ConfirmDialog'
import { EntityBadge } from './ui/Badge'
import { entityMetaOf } from '../theme/entityMeta'

const RELATION_TYPES = ['DEPENDS_ON', 'GENERALIZES', 'PROVES', 'BUILDS_ON', 'EXAMPLE_OF'] as const

interface StructuredContent {
  statement?: string
  proof?: string
  definition?: string
  explanation?: string
  problem?: string
  solution?: string
  note?: string
}

function parseContent(raw: string): StructuredContent | null {
  if (!raw || !raw.trim().startsWith('{')) return null
  try {
    const obj = JSON.parse(raw)
    if (typeof obj === 'object' && obj !== null && !Array.isArray(obj)) {
      return obj as StructuredContent
    }
  } catch {}
  return null
}

const SECTION_LABELS: Record<string, string> = {
  statement: '陈述', proof: '证明', definition: '定义', explanation: '解释',
  problem: '问题', solution: '解答', note: '注记',
}
const SECTION_LABELS_EN: Record<string, string> = {
  statement: 'Statement', proof: 'Proof', definition: 'Definition', explanation: 'Explanation',
  problem: 'Problem', solution: 'Solution', note: 'Note',
}

export default function NodeDetail({ nodeId }: { nodeId: string }) {
  const [node, setNode] = useState<INodeDetail | null>(null)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [translating, setTranslating] = useState(false)
  const [translatedText, setTranslatedText] = useState<string | null>(null)
  const [showOriginal, setShowOriginal] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [tags, setTags] = useState<TagPair[]>([])
  const [tagGroups, setTagGroups] = useState<Record<string, string[]>>({})
  const [tagGroup, setTagGroup] = useState('学科')
  const [tagValue, setTagValue] = useState('')
  const [tagSaving, setTagSaving] = useState(false)
  const [reviewBusy, setReviewBusy] = useState<'' | 'accept' | 'reject'>('')
  const [edgeFormOpen, setEdgeFormOpen] = useState(false)
  const [edgeDir, setEdgeDir] = useState<'out' | 'in'>('out')
  const [edgeType, setEdgeType] = useState<string>('DEPENDS_ON')
  const [edgeTargetId, setEdgeTargetId] = useState('')
  const [edgeBusy, setEdgeBusy] = useState(false)
  const [targets, setTargets] = useState<RelationTarget[]>([])
  const { selectNode, setGraphData, selectedBookId, lang, graphData, bumpGraph, setStatus } = useAppStore()
  const { t } = useI18n()

  const sectionLabels = lang === 'en' ? SECTION_LABELS_EN : SECTION_LABELS

  useEffect(() => {
    setError(null)
    setNode(null)
    getNodeDetail(nodeId)
      .then((data) => {
        if (!data || !data.id) {
          setError(`${t('node.loading')} ${nodeId.slice(0, 8)}...`)
          return
        }
        setNode(data)
        setName(data.name || '')
        setContent(data.content || '')
        try { setTags(JSON.parse((data as any).tags || '[]')) } catch { setTags([]) }
        setTranslatedText(null)
        setShowOriginal(true)
      })
      .catch((err) => {
        setError(`${t('node.loading')}：${err.message}`)
      })
  }, [nodeId])

  useEffect(() => {
    if (!selectedBookId) return
    getTagList(selectedBookId).then(setTagGroups).catch(() => {})
  }, [selectedBookId, nodeId])

  const saveTags = async (next: TagPair[]) => {
    setTags(next)
    setTagSaving(true)
    await setNodeTags(nodeId, next)
    if (selectedBookId) {
      const data = await getGraph(selectedBookId)
      setGraphData(data)
      getTagList(selectedBookId).then(setTagGroups).catch(() => {})
    }
    bumpGraph()
    setTagSaving(false)
  }

  const structured = useMemo(() => parseContent(content), [content])

  const handleSave = async () => {
    await updateNode(nodeId, name, content)
    setNode((prev) => prev ? { ...prev, name, content } : null)
    setEditing(false)
    if (selectedBookId) {
      const data = await getGraph(selectedBookId)
      setGraphData(data)
    }
    bumpGraph()
  }

  const handleDelete = async () => {
    setConfirmDelete(false)
    await deleteNode(nodeId)
    selectNode(null)
    if (selectedBookId) {
      const data = await getGraph(selectedBookId)
      setGraphData(data)
    }
    bumpGraph()
  }

  // ── AI review (ai_pending nodes): accept into graph / send to rework ──

  const refreshGraphData = async () => {
    if (!selectedBookId) return
    const data = await getGraph(selectedBookId)
    setGraphData(data)
    bumpGraph()
  }

  const handleReview = async (accept: boolean) => {
    setReviewBusy(accept ? 'accept' : 'reject')
    setError(null)
    try {
      await aiReviewNode(nodeId, { accept })
      await refreshGraphData()
      const fresh = await getNodeDetail(nodeId)
      if (fresh && fresh.id) setNode(fresh)
      setStatus(accept ? t('node.reviewAccepted') : t('node.reviewRejected'))
    } catch (e) {
      setError(`${t('node.reviewFail')}${String(e).slice(0, 100)}`)
    } finally {
      setReviewBusy('')
    }
  }

  // ── Relations: list / remove / add without deleting the node ─────────

  const relatedEdges = useMemo(() => {
    const edges = graphData?.elements?.edges ?? []
    return edges.filter((e: any) => e.data.source === nodeId || e.data.target === nodeId)
  }, [graphData, nodeId])

  const nodeNameOf = (id: string) => {
    const nodes = graphData?.elements?.nodes ?? []
    return nodes.find((x: any) => x.data.id === id)?.data?.name ?? id.slice(0, 8)
  }

  const openEdgeForm = () => {
    setEdgeFormOpen(true)
    setEdgeTargetId('')
    if (selectedBookId) {
      listRelationTargets(selectedBookId, nodeId).then(setTargets).catch(() => setTargets([]))
    }
  }

  const handleAddEdge = async () => {
    if (!selectedBookId || !edgeTargetId || edgeBusy) return
    setEdgeBusy(true)
    setError(null)
    try {
      await createEdge({
        book_id: selectedBookId,
        source_id: edgeDir === 'out' ? nodeId : edgeTargetId,
        target_id: edgeDir === 'out' ? edgeTargetId : nodeId,
        relation_type: edgeType,
      })
      await refreshGraphData()
      setEdgeFormOpen(false)
      setStatus(t('node.edgeAdded'))
    } catch (e) {
      setError(`${t('node.reviewFail')}${String(e).slice(0, 100)}`)
    } finally {
      setEdgeBusy(false)
    }
  }

  const handleDeleteEdge = async (edgeId: string) => {
    try {
      await deleteEdge(Number(edgeId))
      await refreshGraphData()
      setStatus(t('node.edgeDeleted'))
    } catch (e) {
      setError(`${t('node.reviewFail')}${String(e).slice(0, 100)}`)
    }
  }

  const handleTranslate = async () => {
    setTranslating(true)
    setTranslatedText(null)
    try {
      const result = await translateText(content, 'zh')
      setTranslatedText(result.translated || result.text || '')
    } catch {
      setTranslatedText('Translation failed')
    } finally {
      setTranslating(false)
    }
  }

  if (error) return <div className="p-4 text-caption text-ag-danger">{error}</div>
  if (!node) return <div className="p-4 text-caption text-ag-ink3">{t('node.loading')}</div>

  const meta = entityMetaOf(node.entity_type)

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-3">
        <EntityBadge type={node.entity_type} />
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>
            {editing ? t('node.cancel') : t('node.edit')}
          </Button>
          <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>
            {t('node.delete')}
          </Button>
        </div>
      </div>

      {editing ? (
        <div className="flex flex-col gap-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="ag-focus-ring w-full bg-ag-bg2 rounded-btn px-3 py-1.5 text-body border border-ag-line2 text-ag-ink1"
          />
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={8}
            className="ag-focus-ring w-full bg-ag-bg2 rounded-btn px-3 py-1.5 text-caption ag-mono border border-ag-line2 text-ag-ink1"
          />
          <Button variant="primary" onClick={() => void handleSave()}>{t('node.save')}</Button>
        </div>
      ) : (
        <>
          {node.review_status === 'ai_pending' && (
            <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-card border border-dashed border-ag-cinnabar/60 bg-ag-quoteBg">
              <span className="text-micro ag-mono text-ag-cinnabar">{t('node.reviewPending')}</span>
              <div className="ml-auto flex gap-1.5">
                <Button size="sm" variant="primary" loading={reviewBusy === 'accept'}
                        onClick={() => void handleReview(true)}>
                  ✓ {t('node.reviewAccept')}
                </Button>
                <Button size="sm" variant="danger" loading={reviewBusy === 'reject'}
                        onClick={() => void handleReview(false)}>
                  ✗ {t('node.reviewReject')}
                </Button>
              </div>
            </div>
          )}

          <h3 className="text-h2 font-medium mb-1 text-ag-ink1 leading-tight">
            <MathContent text={node.name} />
          </h3>
          {node.chapter && (
            <p className="ag-mono text-caption text-ag-ink3 mb-4">{t('node.chapter')}{node.chapter}</p>
          )}

          {/* Node tags (grouped labels) */}
          <div className="mb-4">
            <p className="text-caption text-ag-ink3 mb-1.5">{t('node.tags')}</p>
            <div className="flex flex-wrap gap-1.5 mb-1.5">
              {tags.length === 0 && (
                <span className="text-micro text-ag-ink3">{t('node.noTags')}</span>
              )}
              {tags.map((tp, i) => (
                <span
                  key={`${tp.g}:${tp.v}:${i}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-micro rounded-badge border border-ag-line2 bg-ag-bg2 text-ag-ink2"
                >
                  <span className="ag-mono text-ag-ink3">{tp.g}:</span>{tp.v}
                  <button
                    onClick={() => void saveTags(tags.filter((_, j) => j !== i))}
                    disabled={tagSaving}
                    className="ag-focus-ring text-ag-ink3 hover:text-ag-ink1"
                    aria-label={t('node.removeTag')}
                  >✕</button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                value={tagGroup}
                onChange={(e) => setTagGroup(e.target.value)}
                className="ag-focus-ring text-micro bg-ag-bg2 border border-ag-line2 rounded-btn px-1.5 py-0.5 text-ag-ink2"
                aria-label={t('node.tagGroup')}
              >
                {['学科', '章节', '自定义', ...Object.keys(tagGroups).filter((g) => !['学科', '章节', '自定义'].includes(g))]
                  .map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
              <input
                value={tagValue}
                onChange={(e) => setTagValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tagValue.trim()) {
                    void saveTags([...tags, { g: tagGroup, v: tagValue.trim() }])
                    setTagValue('')
                  }
                }}
                placeholder={tagGroup === '自定义' ? t('node.customGroupHint') : t('node.tagValueHint')}
                className="ag-focus-ring text-micro bg-ag-bg2 border border-ag-line2 rounded-btn px-1.5 py-0.5 text-ag-ink2 w-28"
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={tagSaving || !tagValue.trim()}
                onClick={() => {
                  void saveTags([...tags, { g: tagGroup, v: tagValue.trim() }])
                  setTagValue('')
                }}
              >
                {t('node.addTag')}
              </Button>
            </div>
          </div>

          {/* Relations: view / remove / add without deleting the node */}
          <div className="mb-4">
            <p className="text-caption text-ag-ink3 mb-1.5">
              {t('node.relations')}（{relatedEdges.length}）
            </p>
            {relatedEdges.length === 0 && (
              <span className="text-micro text-ag-ink3">{t('node.noRelations')}</span>
            )}
            <div className="flex flex-col gap-1 mb-1.5">
              {relatedEdges.map((e: any) => {
                const out = e.data.source === nodeId
                return (
                  <div key={String(e.data.id)} className="flex items-center gap-1.5 text-caption text-ag-ink2">
                    <span className="ag-mono text-micro text-ag-ink3 px-1.5 py-0.5 rounded-badge border border-ag-line2 bg-ag-bg2 whitespace-nowrap">
                      {t(`graph.relations.${e.data.relation_type}`)}
                    </span>
                    <span className="truncate">
                      {out ? '→ ' : '← '}
                      <MathContent text={nodeNameOf(out ? e.data.target : e.data.source)} />
                    </span>
                    <button
                      onClick={() => void handleDeleteEdge(String(e.data.id))}
                      disabled={edgeBusy}
                      className="ag-focus-ring ml-auto text-ag-ink3 hover:text-ag-danger shrink-0"
                      aria-label={t('node.edgeDeleted')}
                    >✕</button>
                  </div>
                )
              })}
            </div>
            {edgeFormOpen ? (
              <div className="flex flex-col gap-1.5 p-2 rounded-card border border-ag-line2 bg-ag-bg3">
                <div className="flex gap-1.5">
                  <select
                    value={edgeDir}
                    onChange={(e) => setEdgeDir(e.target.value as 'out' | 'in')}
                    className="ag-focus-ring text-micro bg-ag-bg2 border border-ag-line2 rounded-btn px-1.5 py-0.5 text-ag-ink2 flex-1"
                    aria-label={t('node.addEdge')}
                  >
                    <option value="out">{t('node.edgeDirOut')}</option>
                    <option value="in">{t('node.edgeDirIn')}</option>
                  </select>
                  <select
                    value={edgeType}
                    onChange={(e) => setEdgeType(e.target.value)}
                    className="ag-focus-ring text-micro bg-ag-bg2 border border-ag-line2 rounded-btn px-1.5 py-0.5 text-ag-ink2 flex-1"
                    aria-label={t('node.addEdge')}
                  >
                    {RELATION_TYPES.map((k) => (
                      <option key={k} value={k}>{t(`graph.relations.${k}`)}</option>
                    ))}
                  </select>
                </div>
                <select
                  value={edgeTargetId}
                  onChange={(e) => setEdgeTargetId(e.target.value)}
                  className="ag-focus-ring text-caption bg-ag-bg2 border border-ag-line2 rounded-btn px-1.5 py-1 text-ag-ink2 w-full"
                  aria-label={t('node.edgeTarget')}
                >
                  <option value="">{t('node.edgeTarget')}…</option>
                  {targets.map((tg) => (
                    <option key={tg.id} value={tg.id}>[{tg.entity_type}] {tg.name}</option>
                  ))}
                </select>
                <div className="flex gap-1.5 justify-end">
                  <Button size="sm" variant="ghost" onClick={() => setEdgeFormOpen(false)}>
                    {t('node.cancel')}
                  </Button>
                  <Button size="sm" variant="primary" disabled={!edgeTargetId}
                          loading={edgeBusy} onClick={() => void handleAddEdge()}>
                    {t('node.addEdge')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="ghost" onClick={openEdgeForm}>
                + {t('node.addEdge')}
              </Button>
            )}
            {targets.length === 0 && edgeFormOpen && (
              <p className="text-micro text-ag-ink3 mt-1">{t('node.noTargets')}</p>
            )}
          </div>

          {structured ? (
            <div className="flex flex-col gap-3">
              {Object.entries(sectionLabels).map(([key, label]) => {
                const value = (structured as any)[key]
                if (!value) return null
                const isProof = key === 'proof'
                return (
                  <details key={key} open={!isProof} className="group">
                    <summary className={`cursor-pointer text-caption font-medium tracking-wide mb-1.5 select-none
                      ${isProof ? 'text-ag-entityThe' : 'text-ag-entityDef'}`}
                    >
                      {label}
                    </summary>
                    <div className={`text-body leading-relaxed rounded-card p-3 mt-1 border
                      ${isProof ? 'bg-ag-entityTheBg border-ag-line1' : 'bg-ag-bg3 border-ag-line1'}`}>
                      <MathContent text={value} />
                    </div>
                  </details>
                )
              })}
            </div>
          ) : (
            content ? (
              <div>
                <div className="text-body text-ag-ink2 leading-relaxed bg-ag-bg3 rounded-card p-3 border border-ag-line1">
                  <MathContent text={showOriginal ? content : (translatedText || content)} />
                </div>

                {!/[\u4e00-\u9fff]/.test(content.slice(0, 200)) && (
                  <div className="mt-2 flex flex-col gap-2">
                    {!translatedText ? (
                      <Button size="sm" onClick={handleTranslate} loading={translating}>
                        {translating ? t('node.translating') : t('node.translate')}
                      </Button>
                    ) : (
                      <div>
                        <div className="flex items-center gap-2 mb-1.5">
                          <span className="ag-mono text-micro text-ag-ink3">
                            {showOriginal ? t('node.showOriginal') : '中文'}
                          </span>
                          <button
                            onClick={() => setShowOriginal(!showOriginal)}
                            className="ag-focus-ring text-caption text-ag-cinnabar hover:underline"
                          >
                            {showOriginal ? t('node.translate') : t('node.hideOriginal')}
                          </button>
                        </div>
                        {!showOriginal && translatedText && (
                          <div className="text-body text-ag-ink2 leading-relaxed bg-ag-quoteBg rounded-card p-3 border border-ag-line1">
                            <MathContent text={translatedText} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-body text-ag-ink3 italic bg-ag-bg3 rounded-card p-3 border border-ag-line1">
                {t('node.noContent')}
              </div>
            )
          )}
        </>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={t('node.delete')}
        description={`删除「${node.name}」及其全部关系。此操作不可撤销。`}
        confirmLabel={t('node.delete')}
        destructive
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  )
}
