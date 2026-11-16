import { findBuiltinCapabilities } from '@/lib/ai-registry/capabilities-catalog'
import { parseModelKeyStrict } from '@/lib/ai-registry/selection'
import { resolveBuiltinPricing } from '@/lib/ai-registry/pricing-resolution'
import { ensureAiCatalogsRegistered } from '@/lib/ai-exec/catalog-bootstrap'
import { resolveAiProviderManifest } from '@/lib/ai-providers/manifests'
import { getProviderConfig } from '@/lib/user-api/runtime-config'
import { getPlatformEnabledModels } from './catalog'

export type AssistantModelUnavailableReason =
  | 'MODEL_KEY_INVALID'
  | 'MODEL_NOT_ENABLED'
  | 'MODEL_TYPE_INVALID'
  | 'MODEL_NOT_REGISTERED'
  | 'PROVIDER_CREDENTIALS_UNAVAILABLE'
  | 'PROVIDER_BASE_URL_INVALID'
  | 'PROVIDER_RESPONSES_UNSUPPORTED'
  | 'MODEL_PRICING_UNAVAILABLE'

export interface AssistantModelAvailability {
  readonly modelKey: string
  readonly name: string
  readonly usable: boolean
  readonly reason?: AssistantModelUnavailableReason
}

export class AssistantModelUnavailableError extends Error {
  readonly reason: AssistantModelUnavailableReason

  constructor(modelKey: string, reason: AssistantModelUnavailableReason) {
    super(`ASSISTANT_MODEL_UNAVAILABLE: ${modelKey} (${reason})`)
    this.name = 'AssistantModelUnavailableError'
    this.reason = reason
  }
}

/**
 * The single definition of "this model can actually drive the Assistant".
 *
 * Being listed as an enabled LLM is not enough: the Codex runtime speaks the
 * Responses protocol, platform credentials must exist, and text retail pricing
 * must resolve before a model can be saved or sampled. Candidate lists, admin
 * saves, policy fallback and the gateway all call this function.
 */
export async function resolveAssistantModelAvailability(input: {
  readonly modelKey: string
  readonly userId?: string
  /** Admin candidate/save requires enabled; a frozen Turn may keep a model
   *  that was disabled after the Turn started. */
  readonly requireEnabled?: boolean
}): Promise<AssistantModelAvailability> {
  const modelKey = input.modelKey.trim()
  const parsed = parseModelKeyStrict(modelKey)
  if (!parsed) {
    return { modelKey, name: modelKey, usable: false, reason: 'MODEL_KEY_INVALID' }
  }

  ensureAiCatalogsRegistered()
  const enabled = getPlatformEnabledModels()
  const enabledModel = enabled.find((model) => model.modelKey === modelKey)
  if (input.requireEnabled !== false && !enabledModel) {
    return { modelKey, name: modelKey, usable: false, reason: 'MODEL_NOT_ENABLED' }
  }
  if (enabledModel && enabledModel.type !== 'llm') {
    return { modelKey, name: enabledModel.name, usable: false, reason: 'MODEL_TYPE_INVALID' }
  }

  const capabilities = findBuiltinCapabilities('llm', parsed.provider, parsed.modelId)
  const manifest = resolveAiProviderManifest(parsed.provider)
  if (!capabilities && !manifest.customLlm) {
    return { modelKey, name: enabledModel?.name ?? modelKey, usable: false, reason: 'MODEL_NOT_REGISTERED' }
  }

  const codexRuntimeWireApi = capabilities?.llm?.codexRuntimeWireApi ?? manifest.customLlm?.codexRuntimeWireApi
  if (codexRuntimeWireApi !== 'responses') {
    return {
      modelKey,
      name: enabledModel?.name ?? modelKey,
      usable: false,
      reason: 'PROVIDER_RESPONSES_UNSUPPORTED',
    }
  }

  try {
    await getProviderConfig(input.userId ?? '', parsed.provider)
  } catch {
    return {
      modelKey,
      name: enabledModel?.name ?? modelKey,
      usable: false,
      reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
    }
  }

  for (const tokenType of ['input', 'output'] as const) {
    const pricing = resolveBuiltinPricing({
      apiType: 'text',
      model: modelKey,
      face: 'retail',
      selections: { tokenType },
    })
    if (pricing.status !== 'resolved') {
      return {
        modelKey,
        name: enabledModel?.name ?? modelKey,
        usable: false,
        reason: 'MODEL_PRICING_UNAVAILABLE',
      }
    }
  }

  return { modelKey, name: enabledModel?.name ?? modelKey, usable: true }
}

export async function listAssistantModelAvailability(input?: {
  readonly userId?: string
}): Promise<AssistantModelAvailability[]> {
  const models = getPlatformEnabledModels().filter((model) => model.type === 'llm')
  return await Promise.all(models.map(async (model) => await resolveAssistantModelAvailability({
    modelKey: model.modelKey,
    ...(input?.userId ? { userId: input.userId } : {}),
    requireEnabled: true,
  })))
}

export async function assertAssistantModelUsable(input: {
  readonly modelKey: string
  readonly userId?: string
}): Promise<AssistantModelAvailability> {
  const availability = await resolveAssistantModelAvailability({
    ...input,
    requireEnabled: true,
  })
  if (!availability.usable) {
    throw new AssistantModelUnavailableError(availability.modelKey, availability.reason ?? 'MODEL_NOT_ENABLED')
  }
  return availability
}
