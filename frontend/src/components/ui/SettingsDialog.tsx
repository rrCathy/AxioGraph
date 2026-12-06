import { useEffect, useRef, useState } from 'react'
import { getAiSettings, putAiSettings } from '../../services/api'
import type { AiSettings } from '../../types'
import { useI18n } from '../../i18n/useI18n'

interface Props {
  open: boolean
  onClose: () => void
}

type FieldKey = keyof AiSettings

/** AI configuration dialog: endpoint, key and model ids, editable at
 * runtime. Values persist in the local SQLite db (app_settings) and take
 * effect immediately — no backend restart. Empty key field = keep the
 * stored secret; other fields emptied = fall back to backend/.env. */
export default function SettingsDialog({ open, onClose }: Props) {
  const { t } = useI18n()
  const [form, setForm] = useState<AiSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const firstRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setError('')
    setSaved(false)
    setTestResult(null)
    getAiSettings()
      .then(setForm)
      .catch((e) => setError(String(e.message || e)))
    firstRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const setField = (key: FieldKey, value: string) =>
    setForm((f) => (f ? { ...f, [key]: value } : f))

  const handleSave = async () => {
    if (!form) return
    setSaving(true)
    setError('')
    try {
      // api_key: empty = keep stored secret; others: empty = clear override
      const payload: Partial<Record<FieldKey, string | null>> = {}
      for (const key of Object.keys(form) as FieldKey[]) {
        const value = form[key].trim()
        if (key === 'freeapi_api_key') {
          if (value) payload[key] = value
        } else {
          payload[key] = value || null
        }
      }
      const next = await putAiSettings(payload)
      setForm({ ...next, freeapi_api_key: '' }) // never round-trip the secret
      setSaved(true)
    } catch (e) {
      setError(String((e as Error).message || e))
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await fetch('/api/health/llm')
      const data = await res.json()
      const extraction = data?.llm?.extraction
      const chat = data?.llm?.chat
      if (extraction?.ok && chat?.ok) {
        setTestResult({ ok: true, text: `${t('settings.testOk')} — ${extraction.model}` })
      } else {
        const err = extraction?.error || chat?.error || `HTTP ${res.status}`
        setTestResult({ ok: false, text: `${t('settings.testFail')}: ${err}` })
      }
    } catch (e) {
      setTestResult({ ok: false, text: `${t('settings.testFail')}: ${e}` })
    } finally {
      setTesting(false)
    }
  }

  const fields: { key: FieldKey; label: string; hint: string; type?: string; placeholder?: string }[] = [
    {
      key: 'freeapi_base_url', label: t('settings.baseUrl'), type: 'text',
      hint: t('settings.baseUrlHint'),
    },
    {
      key: 'freeapi_api_key', label: t('settings.apiKey'), type: 'password',
      hint: t('settings.apiKeyHint'), placeholder: form?.freeapi_api_key || undefined,
    },
    {
      key: 'freeapi_model', label: t('settings.chatModel'), type: 'text',
      hint: t('settings.chatModelHint'),
    },
    {
      key: 'freeapi_vision_model', label: t('settings.visionModel'), type: 'text',
      hint: t('settings.visionModelHint'),
    },
    {
      key: 'freeapi_embedding_model', label: t('settings.embeddingModel'), type: 'text',
      hint: t('settings.embeddingModelHint'),
    },
  ]

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-labelledby="ag-settings-title"
        className="w-[min(560px,92vw)] max-h-[86vh] overflow-y-auto rounded-overlay border border-ag-line2 bg-ag-bg3 p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="ag-settings-title" className="text-h2 font-medium text-ag-ink1 mb-1">
          {t('settings.title')}
        </h2>
        <p className="text-caption text-ag-ink3 mb-4">{t('settings.subtitle')}</p>

        {!form && !error && <p className="text-body text-ag-ink3 py-6 text-center">{t('settings.loading')}</p>}
        {error && <p className="text-body text-ag-danger mb-3">{error}</p>}

        {form && (
          <div className="space-y-4">
            {fields.map(({ key, label, hint, type = 'text', placeholder }) => (
              <div key={key}>
                <label htmlFor={`set-${key}`} className="block text-caption font-medium text-ag-ink2 mb-1">
                  {label}
                </label>
                <input
                  id={`set-${key}`}
                  ref={key === 'freeapi_base_url' ? firstRef : undefined}
                  type={type}
                  value={form[key]}
                  onChange={(e) => setField(key, e.target.value)}
                  placeholder={placeholder}
                  spellCheck={false}
                  autoComplete="off"
                  className="ag-focus-ring w-full h-8 px-2.5 rounded-btn bg-ag-bg2 border border-ag-line2 text-body text-ag-ink1 ag-mono placeholder:text-ag-ink3"
                />
                <p className="text-2xs text-ag-ink3 mt-1 leading-snug">{hint}</p>
              </div>
            ))}
          </div>
        )}

        {testResult && (
          <p className={`text-caption mt-4 px-2.5 py-1.5 rounded-btn border ${
            testResult.ok
              ? 'text-ag-statusConfirmed border-ag-statusConfirmed'
              : 'text-ag-danger border-ag-danger'
          }`}>
            {testResult.ok ? '✓ ' : '✗ '}{testResult.text}
          </p>
        )}
        {saved && !error && (
          <p className="text-caption text-ag-statusConfirmed mt-4">✓ {t('settings.saved')}</p>
        )}

        <div className="flex items-center gap-2 mt-5">
          <button
            onClick={handleTest}
            disabled={!form || testing}
            className="ag-focus-ring h-8 px-3 rounded-btn text-caption text-ag-ink2 border border-ag-line2 hover:bg-ag-bg4 disabled:opacity-50"
          >
            {testing ? t('settings.testing') : t('settings.test')}
          </button>
          <div className="flex-1" />
          <button
            onClick={onClose}
            className="ag-focus-ring h-8 px-3 rounded-btn text-body text-ag-ink2 border border-ag-line2 hover:bg-ag-bg4"
          >
            {t('settings.close')}
          </button>
          <button
            onClick={handleSave}
            disabled={!form || saving}
            className="ag-focus-ring h-8 px-4 rounded-btn text-body font-medium bg-ag-cinnabar text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving ? t('settings.saving') : t('settings.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
