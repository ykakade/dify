import { useMutation, useQuery } from '@tanstack/react-query'
import { consoleQuery } from '@/service/console'
import { normalizeConsoleLegacyFormDefinition } from './definition'
import { ConsoleFormSession } from './form-session'

/**
 * Administrative handling of a paused V1 form. The backend admits only an owner or admin
 * of the form's workspace; this page never falls back to the public form API.
 */
export default function BackstageHumanInputForm({ formToken }: { formToken: string }) {
  const form = useQuery(
    consoleQuery.form.humanInput.byFormToken.get.queryOptions({
      input: { params: { form_token: formToken } },
      meta: { errorToast: false },
      select: normalizeConsoleLegacyFormDefinition,
      retry: false,
      refetchOnWindowFocus: false,
    }),
  )
  const submission = useMutation(
    consoleQuery.form.humanInput.byFormToken.post.mutationOptions({
      meta: { errorToast: false },
    }),
  )

  return (
    <ConsoleFormSession
      formToken={formToken}
      pagePath={`/human-input/backstage/${encodeURIComponent(formToken)}`}
      form={form}
      submission={submission}
      onSubmit={(inputs, action) =>
        new Promise<void>((resolve) => {
          submission.mutate(
            { params: { form_token: formToken }, body: { inputs, action } },
            { onSettled: () => resolve() },
          )
        })
      }
    />
  )
}
