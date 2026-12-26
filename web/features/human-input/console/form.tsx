import { useMutation, useQuery } from '@tanstack/react-query'
import { consoleQuery } from '@/service/console'
import { normalizeConsoleFormDefinition } from './definition'
import { ConsoleFormSession } from './form-session'

export default function ConsoleHumanInputForm({ formToken }: { formToken: string }) {
  const form = useQuery(
    consoleQuery.form.humanInput.v2.byFormToken.get.queryOptions({
      input: { params: { form_token: formToken } },
      meta: { errorToast: false },
      select: normalizeConsoleFormDefinition,
      retry: false,
      refetchOnWindowFocus: false,
    }),
  )
  const submission = useMutation(
    consoleQuery.form.humanInput.v2.byFormToken.post.mutationOptions({
      meta: { errorToast: false },
    }),
  )

  return (
    <ConsoleFormSession
      formToken={formToken}
      pagePath={`/human-input/${encodeURIComponent(formToken)}`}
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
