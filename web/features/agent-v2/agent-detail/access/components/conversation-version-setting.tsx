import { Switch } from '@langgenius/dify-ui/switch'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@/app/notifications'
import { useAgentPermissions } from '@/features/agent-v2/permissions'
import { consoleQuery } from '@/service/console'
import { getErrorMessage } from '@/utils/error-message'

/** Lets managers choose if existing conversations move to newly published versions. */
export function ConversationVersionSetting({ agentId }: { agentId: string }) {
  const { t } = useTranslation(['agentV2'])
  const { t: tCommon } = useTranslation(['common'])
  const titleId = useId()
  const descriptionId = useId()
  const { canManageAccessPoint } = useAgentPermissions(agentId)
  const policyQuery = useQuery(
    consoleQuery.agent.byAgentId.conversationVersion.get.queryOptions({
      input: { params: { agent_id: agentId } },
    }),
  )
  const updatePolicy = useMutation(
    consoleQuery.agent.byAgentId.conversationVersion.put.mutationOptions({
      meta: { errorToast: false },
      onError: (error) => {
        toast.error(getErrorMessage(error) ?? tCommon(($) => $['actionMsg.modifiedUnsuccessfully']))
      },
    }),
  )

  return (
    <section
      aria-labelledby={titleId}
      className="flex items-center justify-between gap-4 rounded-xl border border-divider-regular p-4"
    >
      <div className="min-w-0">
        <h3 id={titleId} className="system-md-semibold text-text-primary">
          {t(($) => $['agentDetail.access.conversationVersion.title'])}
        </h3>
        <p id={descriptionId} className="mt-0.5 system-xs-regular text-text-tertiary">
          {t(($) => $['agentDetail.access.conversationVersion.description'])}
        </p>
      </div>
      <Switch
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        checked={policyQuery.data?.follow_latest ?? false}
        disabled={!canManageAccessPoint || !policyQuery.data}
        loading={updatePolicy.isPending}
        onCheckedChange={(followLatest) => {
          updatePolicy.mutate({
            params: { agent_id: agentId },
            body: { follow_latest: followLatest },
          })
        }}
      />
    </section>
  )
}
