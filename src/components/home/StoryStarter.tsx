'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import Image from 'next/image'
import { AppIcon } from '@/components/ui/icons'
import { buildStoryPresetMessage, getHomeStoryPreset, type StoryPresetContent } from '@/lib/home/story-presets'

interface StoryStarterProps {
  readonly disabled: boolean
  readonly submitting: boolean
  readonly hasRecovery: boolean
  readonly inputValue: string
  readonly attachmentCount: number
  readonly error: string | null
  readonly onStart: (message: string, title: string) => Promise<void>
}

export default function StoryStarter(props: StoryStarterProps) {
  const locale = useLocale()
  const t = useTranslations('home.storyStarter')
  const preset = getHomeStoryPreset(locale)
  const [draft, setDraft] = useState<StoryPresetContent>(preset.content)
  const [additional, setAdditional] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    return () => { dialog?.close() }
  }, [])

  useEffect(() => {
    if (props.hasRecovery && !props.submitting) dialogRef.current?.close()
  }, [props.hasRecovery, props.submitting])

  const openEditor = () => {
    setDraft(preset.content)
    setAdditional(props.inputValue)
    dialogRef.current?.showModal()
  }

  const start = (content: StoryPresetContent, requirements: string) => props.onStart(
    buildStoryPresetMessage({
      preset, content, additionalRequirements: requirements, instruction: t('instruction'),
      labels: {
        title: t('storyTitle'), logline: t('logline'), genre: t('genre'), source: t('source'),
        characters: t('characters'), relationships: t('relationships'), setting: t('setting'),
        tone: t('tone'), targetDuration: t('duration'), centralConflict: t('conflict'),
        opening: t('opening'), beats: t('beats'), episodeEnding: t('episodeEnding'),
        endingDirection: t('endingDirection'), personality: t('personality'), motivation: t('motivation'),
        additionalRequirements: t('additionalRequirements'),
      },
    }),
    content.title,
  )

  const setField = (field: Exclude<keyof StoryPresetContent, 'characters' | 'relationships' | 'beats'>, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  const textFields = [
    ['setting', 'setting'], ['tone', 'tone'], ['targetDuration', 'duration'],
    ['centralConflict', 'conflict'], ['opening', 'opening'],
    ['episodeEnding', 'episodeEnding'], ['endingDirection', 'endingDirection'],
  ] as const

  return (
    <section aria-labelledby={`${titleId}-section`} className="mx-auto w-full max-w-5xl px-4 pb-12">
      <h2 id={`${titleId}-section`} className="text-lg font-semibold text-[var(--glass-text-primary)]">{t('title')}</h2>
      <p className="mt-1 text-sm text-[var(--glass-text-secondary)]">{t('subtitle')}</p>
      <article className="glass-surface mt-5 grid aspect-[9/16] w-full max-w-80 grid-rows-[minmax(0,2fr)_minmax(0,1fr)] overflow-hidden rounded-2xl border border-[var(--glass-stroke-base)] shadow-lg shadow-slate-900/5">
        <div className="relative min-h-0 overflow-hidden bg-slate-900">
          <Image src={preset.coverImage} alt={t('coverAlt', { title: preset.content.title })} fill sizes="(max-width: 352px) calc(100vw - 32px), 320px" className="object-cover" />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/35 via-transparent to-black/20" aria-hidden="true" />
          <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-4 text-xs text-white">
            <span className="rounded-full border border-white/20 bg-black/25 px-2.5 py-1 backdrop-blur-sm">{preset.content.genre}</span>
            <span className="drop-shadow-sm">{t('episode', { duration: preset.content.targetDuration })}</span>
          </div>
        </div>
        <div className="flex min-h-0 flex-col p-4">
          <h3 className="text-lg font-bold leading-6 tracking-tight text-[var(--glass-text-primary)]">{preset.content.title}</h3>
          <p className="mt-1.5 line-clamp-3 text-xs leading-5 text-[var(--glass-text-secondary)]">{preset.content.logline}</p>
          <div className="mt-auto flex gap-2 pt-3">
            <button
              type="button"
              disabled={props.disabled}
              className="glass-btn-base glass-btn-primary min-h-8 flex-1 px-2 py-1.5 text-xs disabled:opacity-50"
              onClick={() => {
                if (props.inputValue.trim() || props.attachmentCount > 0) openEditor()
                else void start(preset.content, '')
              }}
            >{props.submitting ? t('starting') : t('start')}</button>
            <button type="button" disabled={props.disabled} onClick={openEditor} className="glass-btn-base glass-btn-secondary min-h-8 shrink-0 px-2 py-1.5 text-xs disabled:opacity-50">{t('edit')}</button>
          </div>
        </div>
      </article>
      <p className="mt-3 max-w-80 text-xs leading-5 text-[var(--glass-text-tertiary)]">{t('hint')}</p>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="glass-surface-modal m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-2xl p-0 text-[var(--glass-text-primary)] backdrop:bg-black/40 backdrop:backdrop-blur-sm"
        onCancel={(event) => { if (props.submitting) event.preventDefault() }}
      >
        <form onSubmit={(event) => { event.preventDefault(); if (!props.disabled) void start(draft, additional) }}>
          <header className="flex items-start justify-between gap-4 border-b border-[var(--glass-stroke-base)] p-5 sm:p-6">
            <div>
              <h2 id={titleId} className="text-xl font-semibold">{t('detailsTitle')}</h2>
              <p id={descriptionId} className="mt-1 text-sm text-[var(--glass-text-secondary)]">{t('detailsDescription')}</p>
            </div>
            <button type="button" disabled={props.submitting} aria-label={t('close')} onClick={() => dialogRef.current?.close()} className="glass-btn-base glass-btn-ghost h-9 w-9 shrink-0"><AppIcon name="close" className="h-5 w-5" /></button>
          </header>
          <fieldset disabled={props.disabled} className="space-y-6 p-5 disabled:opacity-60 sm:p-6">
            <div>
              <h3 className="mb-3 font-semibold">{t('characters')}</h3>
              <div className="space-y-4">
                {draft.characters.map((character, index) => (
                  <fieldset key={character.id} className="rounded-xl border border-[var(--glass-stroke-base)] p-4">
                    <legend className="px-1 text-sm font-medium">{character.identity}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(['name', 'identity', 'personality', 'motivation'] as const).map((field) => (
                        <label key={field} className="block text-xs text-[var(--glass-text-secondary)]">
                          {t(field)}
                          <input required maxLength={300} value={character[field]} onChange={(event) => {
                            const value = event.target.value
                            setDraft((current) => ({ ...current, characters: current.characters.map((item, i) => i === index ? { ...item, [field]: value } : item) }))
                          }} className="glass-input-base mt-1 w-full px-3 py-2 text-sm" />
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            </div>
            <details className="rounded-xl border border-[var(--glass-stroke-base)] p-4">
              <summary className="cursor-pointer text-sm font-semibold">{t('story')}</summary>
              <div className="mt-4 space-y-4">
                <h4 className="text-sm font-medium">{t('relationships')}</h4>
                {draft.relationships.map((relationship, index) => (
                  <label key={`${relationship.from}:${relationship.to}`} className="block text-xs text-[var(--glass-text-secondary)]">
                    {draft.characters.find((character) => character.id === relationship.from)?.name} / {draft.characters.find((character) => character.id === relationship.to)?.name}
                    <textarea required rows={2} maxLength={1000} value={relationship.description} onChange={(event) => {
                      const value = event.target.value
                      setDraft((current) => ({ ...current, relationships: current.relationships.map((item, i) => i === index ? { ...item, description: value } : item) }))
                    }} className="glass-textarea-base mt-1 w-full px-3 py-2 text-sm" />
                  </label>
                ))}
                {textFields.map(([field, label]) => (
                  <label key={field} className="block text-xs text-[var(--glass-text-secondary)]">
                    {t(label)}
                    <textarea required rows={field === 'targetDuration' || field === 'tone' ? 1 : 3} maxLength={2000} value={draft[field]} onChange={(event) => setField(field, event.target.value)} className="glass-textarea-base mt-1 w-full px-3 py-2 text-sm" />
                  </label>
                ))}
                <h4 className="text-sm font-medium">{t('beats')}</h4>
                {draft.beats.map((beat, index) => (
                  <label key={index} className="block text-xs text-[var(--glass-text-secondary)]">
                    {t('beat', { n: index + 1 })}
                    <textarea required rows={2} maxLength={2000} value={beat} onChange={(event) => {
                      const value = event.target.value
                      setDraft((current) => ({ ...current, beats: current.beats.map((item, i) => i === index ? value : item) }))
                    }} className="glass-textarea-base mt-1 w-full px-3 py-2 text-sm" />
                  </label>
                ))}
              </div>
            </details>
            <label className="block text-sm font-medium">
              {t('additionalRequirements')}
              <textarea rows={3} maxLength={10000} value={additional} placeholder={t('additionalPlaceholder')} onChange={(event) => setAdditional(event.target.value)} className="glass-textarea-base mt-2 w-full px-3 py-2 text-sm font-normal" />
            </label>
            {props.attachmentCount > 0 && <p className="text-xs text-[var(--glass-text-secondary)]">{t('attachmentsIncluded', { count: props.attachmentCount })}</p>}
          </fieldset>
          <footer className="sticky bottom-0 space-y-3 border-t border-[var(--glass-stroke-base)] bg-white p-5 sm:p-6">
            {props.error && <p role="alert" className="text-sm text-[var(--glass-tone-danger-fg)]">{props.error}</p>}
            <p className="text-xs text-[var(--glass-text-tertiary)]">{t('hint')}</p>
            <div className="flex justify-end gap-3">
              <button type="button" disabled={props.submitting} onClick={() => dialogRef.current?.close()} className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm">{t('cancel')}</button>
              <button type="submit" disabled={props.disabled} className="glass-btn-base glass-btn-primary px-4 py-2 text-sm disabled:opacity-50">{props.submitting ? t('starting') : t('start')}</button>
            </div>
          </footer>
        </form>
      </dialog>
    </section>
  )
}
