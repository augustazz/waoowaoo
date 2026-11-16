import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  enabled: [] as Array<{ modelKey: string; name: string; type: string }>,
  capabilities: undefined as unknown,
  manifest: {} as { customLlm?: { codexRuntimeWireApi?: string } },
  providerConfig: async () => ({}),
  pricing: 'resolved' as 'resolved' | 'unavailable',
}))

vi.mock('@/lib/platform-models/catalog', () => ({
  getPlatformEnabledModels: () => state.enabled,
}))
vi.mock('@/lib/ai-registry/capabilities-catalog', () => ({
  findBuiltinCapabilities: () => state.capabilities,
}))
vi.mock('@/lib/ai-exec/catalog-bootstrap', () => ({
  ensureAiCatalogsRegistered: () => undefined,
}))
vi.mock('@/lib/ai-providers/manifests', () => ({
  resolveAiProviderManifest: () => state.manifest,
}))
vi.mock('@/lib/user-api/runtime-config', () => ({
  getProviderConfig: () => state.providerConfig(),
}))
vi.mock('@/lib/ai-registry/pricing-resolution', () => ({
  resolveBuiltinPricing: () => state.pricing === 'resolved'
    ? { status: 'resolved' }
    : { status: 'not_configured' },
}))

import {
  assertAssistantModelUsable,
  listAssistantModelAvailability,
  resolveAssistantModelAvailability,
} from '@/lib/platform-models/assistant-availability'

const MODEL = 'openrouter::openai/gpt-test'

function enable(overrides: Partial<{ modelKey: string; name: string; type: string }> = {}) {
  state.enabled = [{ modelKey: MODEL, name: 'GPT Test', type: 'llm', ...overrides }]
}

function responsesModel() {
  state.capabilities = { llm: { codexRuntimeWireApi: 'responses' } }
}

beforeEach(() => {
  state.enabled = []
  state.capabilities = undefined
  state.manifest = {}
  state.providerConfig = async () => ({})
  state.pricing = 'resolved'
})

describe('assistant model availability', () => {
  it('rejects malformed model keys before reading any catalog', async () => {
    await expect(resolveAssistantModelAvailability({ modelKey: 'not-a-key' })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_KEY_INVALID',
    })
  })

  it('requires the model to be in the enabled platform pool', async () => {
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_NOT_ENABLED',
    })
  })

  it('rejects enabled non-LLM models', async () => {
    enable({ type: 'image' })
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_TYPE_INVALID',
    })
  })

  it('requires catalog or manifest registration', async () => {
    enable()
    state.capabilities = undefined
    state.manifest = {}
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_NOT_REGISTERED',
    })
  })

  it('rejects LLMs that do not speak the Responses protocol', async () => {
    enable()
    state.capabilities = { llm: { codexRuntimeWireApi: 'chat' } }
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'PROVIDER_RESPONSES_UNSUPPORTED',
    })
  })

  it('rejects when platform or user provider credentials are unavailable', async () => {
    enable()
    responsesModel()
    state.providerConfig = async () => {
      throw new Error('PROVIDER_AUTH_INVALID')
    }
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
    })
  })

  it('rejects models whose text retail pricing cannot resolve', async () => {
    enable()
    responsesModel()
    state.pricing = 'unavailable'
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_PRICING_UNAVAILABLE',
    })
  })

  it('accepts only the full LLM + Responses + credentials + pricing intersection', async () => {
    enable()
    responsesModel()
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      modelKey: MODEL,
      name: 'GPT Test',
      usable: true,
    })
  })

  it('lets a frozen Turn keep a model removed from the enabled pool', async () => {
    enable()
    responsesModel()
    // Simulate the admin disabling the model after the Turn started.
    state.enabled = []
    await expect(resolveAssistantModelAvailability({
      modelKey: MODEL,
      requireEnabled: false,
    })).resolves.toMatchObject({ usable: true })
    await expect(resolveAssistantModelAvailability({ modelKey: MODEL })).resolves.toMatchObject({
      usable: false,
      reason: 'MODEL_NOT_ENABLED',
    })
  })

  it('lists only LLM candidates with their usability', async () => {
    state.enabled = [
      { modelKey: MODEL, name: 'GPT Test', type: 'llm' },
      { modelKey: 'openrouter::image', name: 'Image', type: 'image' },
      { modelKey: 'google::gemini', name: 'Gemini', type: 'llm' },
    ]
    state.capabilities = { llm: { codexRuntimeWireApi: 'responses' } }
    const list = await listAssistantModelAvailability()
    expect(list).toHaveLength(2)
    expect(list.find((item) => item.modelKey === MODEL)).toMatchObject({
      usable: true,
    })
  })

  it('throws a typed error when an admin tries to save an unusable model', async () => {
    enable()
    state.capabilities = { llm: { codexRuntimeWireApi: 'chat' } }
    await expect(assertAssistantModelUsable({ modelKey: MODEL })).rejects.toMatchObject({
      name: 'AssistantModelUnavailableError',
      reason: 'PROVIDER_RESPONSES_UNSUPPORTED',
    })
  })
})
