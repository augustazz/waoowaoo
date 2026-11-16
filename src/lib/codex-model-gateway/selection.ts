import { resolveLlmRuntimeModel } from '@/lib/ai-exec/llm-runtime'
import { getUserModelConfig } from '@/lib/config-service'
import { getProviderConfig, resolveFrozenModelSelection } from '@/lib/user-api/runtime-config'
import { resolveAiProviderManifest } from '@/lib/ai-providers/manifests'
import { resolveAssistantModelAvailability } from '@/lib/platform-models/assistant-availability'
import { verifyWaoRuntimeToken } from '@/lib/wao-mcp/runtime-token'
import {
  CODEX_MODEL_GATEWAY_ASSISTANT_ID,
  CODEX_MODEL_GATEWAY_PATH,
  CODEX_MODEL_GATEWAY_PROVIDER_ID,
  CODEX_RUNTIME_BEARER_ENV_KEY,
  CodexModelGatewayError,
  type CodexModelGatewayRuntimeConfig,
  type CodexModelGatewayScope,
} from './contracts'

function requireIdentity(value: string): string {
  if (!value || value !== value.trim()) {
    throw new CodexModelGatewayError('SCOPE_INVALID', 403)
  }
  return value
}

export function normalizeCodexModelGatewayScope(
  scope: CodexModelGatewayScope,
): CodexModelGatewayScope {
  const userId = requireIdentity(scope.userId)
  const projectId = requireIdentity(scope.projectId)
  if (scope.assistantId !== CODEX_MODEL_GATEWAY_ASSISTANT_ID) {
    throw new CodexModelGatewayError('SCOPE_INVALID', 403)
  }
  return {
    userId,
    projectId,
    assistantId: CODEX_MODEL_GATEWAY_ASSISTANT_ID,
  }
}

function parseBaseUrl(
  value: string,
  errorCode: 'PROVIDER_BASE_URL_INVALID' | 'RUNTIME_BASE_URL_INVALID',
): URL {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new CodexModelGatewayError(errorCode, 503)
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
  ) {
    throw new CodexModelGatewayError(errorCode, 503)
  }
  return parsed
}

function buildResponsesEndpoint(baseUrl: string): string {
  const parsed = parseBaseUrl(baseUrl, 'PROVIDER_BASE_URL_INVALID')
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, '')}/responses`
  return parsed.toString()
}

function buildRuntimeGatewayBaseUrl(runtimeReachableWaoBaseUrl: string): string {
  const parsed = parseBaseUrl(
    runtimeReachableWaoBaseUrl,
    'RUNTIME_BASE_URL_INVALID',
  )
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, '')}${CODEX_MODEL_GATEWAY_PATH}`
  return parsed.toString().replace(/\/$/u, '')
}

async function resolveSelectedAssistantModel(
  scope: CodexModelGatewayScope,
  options?: { readonly modelKey?: string; readonly allowDisabledModel?: boolean },
) {
  const modelKey = options?.modelKey
    ?? (await getUserModelConfig(scope.userId)).assistantModel?.trim()
    ?? ''
  if (!modelKey) {
    throw new CodexModelGatewayError(
      'ASSISTANT_MODEL_NOT_CONFIGURED',
      422,
    )
  }

  const availability = await resolveAssistantModelAvailability({
    modelKey,
    userId: scope.userId,
    requireEnabled: !options?.allowDisabledModel,
  })
  if (!availability.usable) {
    if (availability.reason === 'PROVIDER_RESPONSES_UNSUPPORTED') {
      throw new CodexModelGatewayError('PROVIDER_RESPONSES_UNSUPPORTED', 422)
    }
    if (
      availability.reason === 'PROVIDER_CREDENTIALS_UNAVAILABLE'
      || availability.reason === 'PROVIDER_BASE_URL_INVALID'
    ) {
      throw new CodexModelGatewayError('PROVIDER_CONFIG_UNAVAILABLE', 503)
    }
    throw new CodexModelGatewayError('ASSISTANT_MODEL_UNSUPPORTED', 422)
  }

  let selection: { readonly provider: string; readonly modelId: string; readonly modelKey: string }
  try {
    if (options?.allowDisabledModel) {
      const frozen = resolveFrozenModelSelection(modelKey, 'llm')
      selection = { provider: frozen.provider, modelId: frozen.modelId, modelKey: frozen.modelKey }
    } else {
      selection = await resolveLlmRuntimeModel(scope.userId, modelKey)
    }
  } catch {
    throw new CodexModelGatewayError('ASSISTANT_MODEL_UNSUPPORTED', 422)
  }
  const manifest = resolveAiProviderManifest(selection.provider)

  let providerConfig: Awaited<ReturnType<typeof getProviderConfig>>
  try {
    providerConfig = await getProviderConfig(
      scope.userId,
      selection.provider,
    )
  } catch {
    throw new CodexModelGatewayError(
      'PROVIDER_CONFIG_UNAVAILABLE',
      503,
    )
  }
  const providerBaseUrl = providerConfig.baseUrl?.trim() || ''
  if (!providerBaseUrl) {
    throw new CodexModelGatewayError('PROVIDER_BASE_URL_INVALID', 503)
  }
  return {
    selection,
    providerKey: manifest.providerKey,
    providerApiKey: providerConfig.apiKey,
    ...(providerConfig.proxyUrl ? { providerProxyUrl: providerConfig.proxyUrl } : {}),
    responsesEndpoint: buildResponsesEndpoint(providerBaseUrl),
  }
}

export async function resolveCodexModelGatewayUpstream(
  scopeValue: CodexModelGatewayScope,
  options?: { readonly frozenModelKey?: string },
): Promise<{
  readonly runtimeModelId: string
  readonly providerKey: string
  readonly modelId: string
  readonly modelKey: string
  readonly responsesEndpoint: string
  readonly providerApiKey: string
  readonly providerProxyUrl?: string
}> {
  const scope = normalizeCodexModelGatewayScope(scopeValue)
  const frozenModelKey = options?.frozenModelKey?.trim()
  const resolved = await resolveSelectedAssistantModel(scope, frozenModelKey
    ? { modelKey: frozenModelKey, allowDisabledModel: true }
    : undefined)
  return {
    runtimeModelId: resolved.selection.modelId,
    providerKey: resolved.providerKey,
    modelId: resolved.selection.modelId,
    modelKey: resolved.selection.modelKey,
    responsesEndpoint: resolved.responsesEndpoint,
    providerApiKey: resolved.providerApiKey,
    ...(resolved.providerProxyUrl ? { providerProxyUrl: resolved.providerProxyUrl } : {}),
  }
}

/**
 * Produces the complete custom-provider projection consumed by the assistant
 * runtime. Provider credentials never cross this boundary; the returned token
 * is the exact Wao project capability already used by MCP.
 */
export async function resolveCodexModelGatewayRuntimeConfig(params: {
  readonly scope: CodexModelGatewayScope
  readonly runtimeReachableWaoBaseUrl: string
  readonly runtimeBearerToken: string
}): Promise<CodexModelGatewayRuntimeConfig> {
  const scope = normalizeCodexModelGatewayScope(params.scope)
  const tokenScope = verifyWaoRuntimeToken(params.runtimeBearerToken)
  if (
    tokenScope.userId !== scope.userId
    || tokenScope.projectId !== scope.projectId
    || tokenScope.assistantId !== scope.assistantId
  ) {
    throw new CodexModelGatewayError(
      'RUNTIME_TOKEN_SCOPE_MISMATCH',
      403,
    )
  }
  const resolved = await resolveSelectedAssistantModel(scope)
  return {
    runtimeModelId: resolved.selection.modelId,
    modelId: resolved.selection.modelId,
    modelKey: resolved.selection.modelKey,
    modelProviderId: CODEX_MODEL_GATEWAY_PROVIDER_ID,
    baseUrl: buildRuntimeGatewayBaseUrl(
      params.runtimeReachableWaoBaseUrl,
    ),
    wireApi: 'responses',
    bearerTokenEnvironmentKey: CODEX_RUNTIME_BEARER_ENV_KEY,
    bearerToken: params.runtimeBearerToken,
    requestMaxRetries: 1,
    streamMaxRetries: 2,
  }
}
