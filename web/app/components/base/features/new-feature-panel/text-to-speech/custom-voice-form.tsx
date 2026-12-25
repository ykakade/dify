import { Button } from '@langgenius/dify-ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@langgenius/dify-ui/field'
import { Form } from '@langgenius/dify-ui/form'
import { Input } from '@langgenius/dify-ui/input'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { consoleClient } from '@/service/console'

export type VoiceOwner = { agentId: string } | { appId: string }

type CustomVoiceFormProps = {
  owner: VoiceOwner
  sampleText: string
  savedVoice?: string
  onVerified: (voice: string) => void
}

const synthesize = (owner: VoiceOwner, body: { voice: string; text: string }) =>
  'agentId' in owner
    ? consoleClient.agent.byAgentId.textToAudio.post({ params: { agent_id: owner.agentId }, body })
    : consoleClient.apps.byAppId.textToAudio.post({ params: { app_id: owner.appId }, body })

/**
 * Accepts a voice ID that the TTS model does not list. The model runtime cannot look up an unlisted
 * ID, so the form speaks a sample with it and reports the ID only when the model returns audio.
 */
export function CustomVoiceForm({
  owner,
  sampleText,
  savedVoice,
  onVerified,
}: CustomVoiceFormProps) {
  const { t } = useTranslation(['appDebug'])
  const verify = useMutation({
    mutationFn: async (voice: string) => {
      const audio = await synthesize(owner, { voice, text: sampleText })
      if (!audio?.size) throw new Error('The TTS model returned no audio')
    },
    meta: { errorToast: false },
  })

  return (
    <Form<{ voiceId: string }>
      className="mt-2"
      errors={
        verify.isError
          ? { voiceId: t(($) => $['voice.voiceSettings.voiceIdRejected'], { ns: 'appDebug' }) }
          : undefined
      }
      onFormSubmit={({ voiceId }) => {
        if (verify.isPending) return
        const voice = voiceId.trim()
        // A call-level callback does not run after the form unmounts, so choosing a preset or
        // closing the panel discards a pending verification.
        verify.mutate(voice, { onSuccess: () => onVerified(voice) })
      }}
    >
      <Field
        name="voiceId"
        validate={(value) =>
          typeof value === 'string' && value.trim()
            ? null
            : t(($) => $['voice.voiceSettings.voiceIdRequired'], { ns: 'appDebug' })
        }
      >
        <FieldLabel>{t(($) => $['voice.voiceSettings.voiceId'], { ns: 'appDebug' })}</FieldLabel>
        <div className="flex items-center gap-1">
          <Input
            className="min-w-0 grow"
            defaultValue={savedVoice}
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" className="shrink-0" loading={verify.isPending}>
            {t(($) => $['voice.voiceSettings.verifyVoice'], { ns: 'appDebug' })}
          </Button>
        </div>
        <FieldDescription>
          {t(($) => $['voice.voiceSettings.voiceIdDescription'], { ns: 'appDebug' })}
        </FieldDescription>
        <FieldError />
      </Field>
    </Form>
  )
}
