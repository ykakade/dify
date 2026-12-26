import type { NewModelPayload } from './handle'
import { zModelType } from '@dify/contracts/api/console/workspaces/zod.gen'
import { DialogBody } from '@langgenius/dify-ui/dialog'
import { useMutation } from '@tanstack/react-query'
import { omit } from 'es-toolkit/object'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@/app/notifications'
import { useCredentialPermissions } from '@/hooks/use-credential-permissions'
import { consoleQuery } from '@/service/console'
import { useRevealProviderModels } from '../atoms'
import CredentialSelector from '../model-auth/credential-selector'
import { getCompatibleConnections } from '../openai-compatible'
import { CredentialFields } from './credential-fields'
import { CredentialFooter } from './footer'
import { modelCredentialDialog } from './handle'
import { credentialSubmission } from './submission'
import { CredentialSubmitError } from './submit-error'
import { useCredentialFields } from './use-credential-fields'

const connectionFields = ['api_key', 'endpoint_url', 'rerank_endpoint_url']

const { credentials } = consoleQuery.workspaces.current.modelProviders.byProvider.models

/** The model named in the submitted form. */
function readModel({ __model_name: model, __model_type }: Record<string, unknown>) {
  const { data: model_type } = zModelType.safeParse(__model_type)
  if (typeof model === 'string' && model && model_type) return { model, model_type }
}

export function NewModelForm({ payload }: { payload: NewModelPayload }) {
  const { provider } = payload
  const formId = useId()
  const { t } = useTranslation(['modelProvider'])
  const { canCreateCredential, canUseCredential, canManageCredential } = useCredentialPermissions()
  const connections =
    canUseCredential && canManageCredential && canCreateCredential
      ? getCompatibleConnections(provider)
      : []
  const [sourceId, setSourceId] = useState<string>()
  const source = connections.find((item) => item.credential_id === sourceId)
  const revealProviderModels = useRevealProviderModels()
  const creation = useMutation(credentials.post.mutationOptions(credentialSubmission))
  const fields = useCredentialFields(payload)

  return (
    <>
      <DialogBody>
        {connections.length > 0 && (
          <div className="mb-4">
            <div className="mb-1 flex h-6 items-center system-sm-medium text-text-secondary">
              {t(($) => $['modelProvider.auth.modelCredential'], { ns: 'modelProvider' })}
            </div>
            <CredentialSelector
              credentials={connections}
              selection={source ?? 'new'}
              disabled={creation.isPending}
              onSelect={(next) => {
                creation.reset()
                setSourceId(next === 'new' ? undefined : next.credential_id)
              }}
            />
          </div>
        )}
        <CredentialFields
          {...fields}
          formSchemas={
            source
              ? fields.formSchemas.filter(
                  ({ name }) =>
                    name !== '__authorization_name__' && !connectionFields.includes(name),
                )
              : fields.formSchemas
          }
          id={formId}
          onSubmit={(submitted) => {
            const model = readModel(submitted.credentials)
            if (creation.isPending || !canCreateCredential || !model) return
            // Hidden fields can retain a draft when switching from a new connection.
            const body = source
              ? {
                  ...model,
                  source_credential_id: source.credential_id,
                  credentials: omit(submitted.credentials, connectionFields),
                }
              : { ...submitted, ...model }
            creation.mutate(
              { params: { provider: provider.provider }, body },
              {
                onSuccess: () => {
                  toast.success(
                    t(($) => $['modelProvider.auth.modelAdded'], { ns: 'modelProvider' }),
                  )
                  revealProviderModels(provider)
                  modelCredentialDialog.close()
                },
              },
            )
          }}
        />
      </DialogBody>
      <CredentialSubmitError error={creation.error} />
      <CredentialFooter payload={payload} form={formId} disabled={!canCreateCredential} />
    </>
  )
}
