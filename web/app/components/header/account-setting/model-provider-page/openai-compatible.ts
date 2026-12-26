import type { Credential, ModelProvider } from './declarations'

export const openAICompatiblePlugin = 'langgenius/openai_api_compatible'

/** A credential name is unique per model, so include the source model in each option. */
export function getCompatibleConnections(provider: ModelProvider): Credential[] {
  if (provider.provider !== `${openAICompatiblePlugin}/openai_api_compatible`) return []
  return (provider.custom_configuration.custom_models ?? []).flatMap(
    ({ current_credential_id, current_credential_name, model }) =>
      current_credential_id && current_credential_name
        ? [
            {
              credential_id: current_credential_id,
              credential_name: `${current_credential_name} (${model})`,
            },
          ]
        : [],
  )
}
