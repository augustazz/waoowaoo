import zhHome from '../../../messages/zh/home.json'
import enHome from '../../../messages/en/home.json'

export interface StoryCharacter {
  readonly id: string
  readonly name: string
  readonly identity: string
  readonly personality: string
  readonly motivation: string
}

interface StoryRelationship {
  readonly from: string
  readonly to: string
  readonly description: string
}

export interface StoryPresetContent {
  readonly title: string
  readonly logline: string
  readonly genre: string
  readonly tone: string
  readonly setting: string
  readonly characters: readonly StoryCharacter[]
  readonly relationships: readonly StoryRelationship[]
  readonly centralConflict: string
  readonly opening: string
  readonly beats: readonly string[]
  readonly episodeEnding: string
  readonly endingDirection: string
  readonly targetDuration: string
}

export interface StoryPreset {
  readonly id: string
  readonly version: number
  readonly coverImage: string
  readonly content: StoryPresetContent
}

export type StoryBriefLabels = Readonly<Record<
  keyof StoryPresetContent | 'source' | 'personality' | 'motivation' | 'additionalRequirements',
  string
>>

// Both locale catalogs implement the same content contract. IDs remain stable
// across translations and names are resolved from the current edited copy.
export function getHomeStoryPreset(locale: string): StoryPreset {
  return {
    id: 'ten-minute-warning',
    version: 1,
    coverImage: '/images/story-presets/ten-minute-warning-cover.jpg',
    content: locale === 'zh'
      ? zhHome.storyStarter.preset satisfies StoryPresetContent
      : enHome.storyStarter.preset satisfies StoryPresetContent,
  }
}

export function buildStoryPresetMessage(input: {
  readonly preset: StoryPreset
  readonly content: StoryPresetContent
  readonly additionalRequirements: string
  readonly instruction: string
  readonly labels: StoryBriefLabels
}): string {
  const { preset, content, additionalRequirements, instruction, labels } = input
  const names = new Map(content.characters.map((character) => [character.id, character.name.trim()]))
  const field = (key: keyof StoryPresetContent, value: string) => `${labels[key]}\n${value.trim()}`
  // Keep the actual chosen setup readable in the project conversation. Resolve
  // relationships from this edited copy, never from the preset's default names.
  return [
    instruction,
    `${labels.source}: ${preset.content.title} · v${preset.version}`,
    field('title', content.title),
    field('logline', content.logline),
    field('genre', content.genre),
    field('targetDuration', content.targetDuration),
    field('tone', content.tone),
    field('setting', content.setting),
    field('characters', content.characters.map((character) => [
      `${character.name.trim()} · ${character.identity.trim()}`,
      `${labels.personality}: ${character.personality.trim()}`,
      `${labels.motivation}: ${character.motivation.trim()}`,
    ].join('\n')).join('\n\n')),
    field('relationships', content.relationships.map((relationship) => (
      `${names.get(relationship.from)} / ${names.get(relationship.to)}: ${relationship.description.trim()}`
    )).join('\n')),
    field('centralConflict', content.centralConflict),
    field('opening', content.opening),
    field('beats', content.beats.map((beat, index) => `${index + 1}. ${beat.trim()}`).join('\n')),
    field('episodeEnding', content.episodeEnding),
    field('endingDirection', content.endingDirection),
    additionalRequirements.trim() ? `${labels.additionalRequirements}\n${additionalRequirements.trim()}` : '',
  ].filter(Boolean).join('\n\n')
}
