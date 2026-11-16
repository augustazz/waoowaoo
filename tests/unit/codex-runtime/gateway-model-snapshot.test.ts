import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  liveModelKey: 'openrouter::live-model',
  liveResolver: vi.fn(),
  frozenResolver: vi.fn((modelKey: string) => {
    const [provider, ...rest] = modelKey.split('::')
    return { provider, modelId: rest.join('::'), modelKey }
  }),
}))

vi.mock('@/lib/config-service', () => ({
  getUserModelConfig: async () => ({ assistantModel: state.liveModelKey }),
}))
vi.mock('@/lib/ai-exec/llm-runtime', () => ({
  resolveLlmRuntimeModel: (...args: unknown[]) => state.liveResolver(...args),
}))
vi.mock('@/lib/user-api/runtime-config', () => ({
  resolveFrozenModelSelection: (modelKey: string) => state.frozenResolver(modelKey),
  getProviderConfig: async () => ({ apiKey: 'provider-key', baseUrl: 'https://provider.example/v1' }),
}))
vi.mock('@/lib/ai-providers/manifests', () => ({
  resolveAiProviderManifest: () => ({ providerKey: 'openrouter' }),
}))
vi.mock('@/lib/platform-models/assistant-availability', () => ({
  resolveAssistantModelAvailability: async () => ({ usable: true, modelKey: 'x', name: 'x' }),
}))

import { resolveCodexModelGatewayUpstream } from '@/lib/codex-model-gateway/selection'
import { CODEX_MODEL_GATEWAY_ASSISTANT_ID } from '@/lib/codex-model-gateway/contracts'

const scope = {
  userId: 'user-1',
  projectId: 'project-1',
  assistantId: CODEX_MODEL_GATEWAY_ASSISTANT_ID,
}

beforeEach(() => {
  state.liveResolver.mockReset()
  state.liveResolver.mockResolvedValue({
    provider: 'openrouter',
    modelId: 'live-model',
    modelKey: state.liveModelKey,
    variantSubKind: 'official',
  })
  state.frozenResolver.mockClear()
})

describe('gateway model resolution', () => {
  it('uses the Turn snapshot instead of the current admin policy', async () => {
    const upstream = await resolveCodexModelGatewayUpstream(scope, {
      frozenModelKey: 'openrouter::frozen-model',
    })
    expect(upstream.modelKey).toBe('openrouter::frozen-model')
    expect(upstream.runtimeModelId).toBe('frozen-model')
    expect(state.frozenResolver).toHaveBeenCalledWith('openrouter::frozen-model')
    // The live policy resolver must never run for an active Turn: otherwise an
    // admin change between samples would produce REQUEST_MODEL_MISMATCH.
    expect(state.liveResolver).not.toHaveBeenCalled()
  })

  it('falls back to the current policy for legacy Turns without a snapshot', async () => {
    const upstream = await resolveCodexModelGatewayUpstream(scope)
    expect(upstream.modelKey).toBe('openrouter::live-model')
    expect(state.liveResolver).toHaveBeenCalledWith('user-1', 'openrouter::live-model')
  })
})
