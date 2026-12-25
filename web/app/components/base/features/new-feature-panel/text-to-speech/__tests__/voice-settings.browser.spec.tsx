import { useState } from 'react'
import { page, userEvent } from 'vite-plus/test/browser'
import { createWavFixture } from '@/test/browser-media'
import { apiError, hold, setupFakeApi } from '@/test/fake-api'
import { createTestNavigation } from '@/test/navigation'
import { TtsAutoPlay } from '@/types/app'
import { renderFeature } from '../../__tests__/feature-browser-test-env'
import VoiceSettings from '../voice-settings'

// The contracts require UUID app and agent ids.
const appId = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'
const agentId = '6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c'
vi.unmock('react-i18next')

const voices = [
  { name: 'Alloy', value: 'alloy' },
  { name: 'Echo', value: 'echo' },
]
const fake = setupFakeApi(() => ({
  console: {
    apps: {
      byAppId: { textToAudio: { voices: { get: () => voices }, post: () => new Blob(['audio']) } },
    },
    agent: {
      byAgentId: {
        textToAudio: { voices: { get: () => voices }, post: () => new Blob(['audio']) },
      },
    },
  },
}))

beforeEach(async () => {
  await page.viewport(1100, 800)
})

function routeTo(params: { appId?: string; agentId?: string }) {
  const resourceId = params.appId ?? params.agentId
  const url = resourceId ? `/resources/${resourceId}/configuration` : '/configuration'
  const { NavigationProvider } = createTestNavigation({ url, params })
  return NavigationProvider
}

function Settings({ disabled = false }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <VoiceSettings
      open={open}
      onOpen={setOpen}
      disabled={disabled}
      trigger={<button type="button">Settings</button>}
    />
  )
}

it.each(['app', 'agent'] as const)(
  'loads %s voices and keeps native keyboard selections and autoplay across reopening',
  async (route) => {
    const Route = routeTo(route === 'app' ? { appId } : { agentId })
    const voiceList =
      route === 'app'
        ? fake.console.apps.byAppId.textToAudio.voices.get
        : fake.console.agent.byAgentId.textToAudio.voices.get
    const { screen, store } = await renderFeature(
      <Route>
        <Settings />
      </Route>,
      {
        text2speech: {
          enabled: true,
          language: 'en-US',
          voice: 'alloy',
          autoPlay: TtsAutoPlay.disabled,
        },
      },
    )
    const trigger = screen.getByRole('button', { name: 'Settings', exact: true })
    await trigger.click()
    const voice = screen.getByRole('combobox', { name: 'Voice', exact: true })
    await expect.element(voice).toHaveTextContent('Alloy')
    await expect
      .poll(() => voiceList)
      .toHaveBeenCalledWith({
        params: route === 'app' ? { app_id: appId } : { agent_id: agentId },
        query: { language: 'en-US' },
      })
    await voice.click()
    await expect.element(screen.getByRole('option', { name: 'Alloy', exact: true })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    await expect.element(screen.getByRole('option', { name: 'Echo', exact: true })).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect.element(voice).toHaveTextContent('Echo')
    await expect.element(voice).toHaveFocus()
    expect(store.getState().features.text2speech?.voice).toBe('echo')
    await screen.getByRole('switch').click()
    await expect.element(screen.getByRole('switch')).toBeChecked()
    expect(store.getState().features.text2speech?.autoPlay).toBe(TtsAutoPlay.enabled)
    await screen.getByRole('combobox', { name: 'Language', exact: true }).click()
    await screen.getByRole('option', { name: 'Chinese', exact: true }).click()
    await expect
      .element(screen.getByRole('combobox', { name: 'Language', exact: true }))
      .toHaveTextContent('Chinese')
    await expect
      .poll(() => voiceList)
      .toHaveBeenCalledWith({
        params: route === 'app' ? { app_id: appId } : { agent_id: agentId },
        query: { language: 'zh-Hans' },
      })
    await screen.getByRole('button', { name: 'Close', exact: true }).click()
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    await expect.element(trigger).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect
      .element(screen.getByRole('combobox', { name: 'Voice', exact: true }))
      .toHaveTextContent('Echo')
    await expect.element(screen.getByRole('switch')).toBeChecked()
    await screen.getByRole('switch').click()
    await expect.element(screen.getByRole('switch')).not.toBeChecked()
    expect(store.getState().features.text2speech?.autoPlay).toBe(TtsAutoPlay.disabled)
  },
)

it('auditions the displayed fallback voice with the real language catalog and native audio', async () => {
  const Route = routeTo({ agentId })
  const wav = createWavFixture({ duration: 10 })
  onTestFinished(wav.revoke)
  fake.console.agent.byAgentId.textToAudio.post.mockReturnValue(
    new Blob([Uint8Array.from(wav.bytes)], { type: 'audio/wav' }),
  )
  const { screen } = await renderFeature(
    <Route>
      <Settings />
    </Route>,
    { text2speech: { enabled: true, language: '', voice: 'removed-voice' } },
  )
  await screen.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect
    .element(screen.getByRole('combobox', { name: 'Language', exact: true }))
    .toHaveTextContent('English')
  await expect
    .element(screen.getByRole('combobox', { name: 'Voice', exact: true }))
    .toHaveTextContent('Alloy')
  await screen.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.element(screen.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled()
  await expect
    .poll(() => fake.console.agent.byAgentId.textToAudio.post)
    .toHaveBeenCalledExactlyOnceWith({
      params: { agent_id: agentId },
      body: { streaming: true, voice: 'alloy', text: 'Hello, Dify!' },
    })
  await screen.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.element(screen.getByRole('button', { name: 'Play', exact: true })).toBeEnabled()
})

it.each(['app', 'agent'] as const)(
  'saves a custom %s voice only after the TTS model speaks with it',
  async (route) => {
    const Route = routeTo(route === 'app' ? { appId } : { agentId })
    const synthesize =
      route === 'app'
        ? fake.console.apps.byAppId.textToAudio.post
        : fake.console.agent.byAgentId.textToAudio.post
    const { screen, store } = await renderFeature(
      <Route>
        <Settings />
      </Route>,
      { text2speech: { enabled: true, language: 'en-US', voice: 'alloy' } },
    )
    const speech = () => store.getState().features.text2speech
    await screen.getByRole('button', { name: 'Settings', exact: true }).click()
    const voice = screen.getByRole('combobox', { name: 'Voice', exact: true })
    await voice.click()
    await screen.getByRole('option', { name: 'Custom voice', exact: true }).click()
    const input = screen.getByRole('textbox', { name: 'Voice ID', exact: true })
    const submit = screen.getByRole('button', { name: 'Verify and use', exact: true })
    // Opening the form is not a choice yet.
    expect(speech()?.voice).toBe('alloy')

    await submit.click()
    await expect.element(input).toHaveAccessibleDescription(/Enter a voice ID\./)
    expect(synthesize).not.toHaveBeenCalled()

    synthesize.mockImplementationOnce(() => {
      throw apiError({ status: 400, message: 'unknown voice', code: 'completion_request_error' })
    })
    await input.fill('unknown-voice')
    await submit.click()
    await expect.element(input).toHaveAccessibleDescription(/could not generate speech/)
    expect(speech()).toEqual({ enabled: true, language: 'en-US', voice: 'alloy' })

    const pending =
      route === 'app'
        ? hold(fake.console.apps.byAppId.textToAudio.post)
        : hold(fake.console.agent.byAgentId.textToAudio.post)
    await input.fill('  cloned-voice-id ')
    await submit.click()
    await pending.arrived
    expect(speech()?.voice).toBe('alloy')
    pending.resolve(new Blob(['audio']))
    await expect.poll(speech).toEqual({
      enabled: true,
      language: 'en-US',
      voice: 'cloned-voice-id',
      customVoice: true,
    })
    expect(synthesize).toHaveBeenLastCalledWith({
      params: route === 'app' ? { app_id: appId } : { agent_id: agentId },
      body: { voice: 'cloned-voice-id', text: 'Hello, Dify!' },
    })
  },
)

it('restores and auditions a saved custom voice, and a preset replaces it', async () => {
  const Route = routeTo({ agentId })
  const wav = createWavFixture({ duration: 10 })
  onTestFinished(wav.revoke)
  fake.console.agent.byAgentId.textToAudio.post.mockReturnValue(
    new Blob([Uint8Array.from(wav.bytes)], { type: 'audio/wav' }),
  )
  const { screen, store } = await renderFeature(
    <Route>
      <Settings />
    </Route>,
    {
      text2speech: {
        enabled: true,
        language: 'en-US',
        voice: 'cloned-voice-id',
        customVoice: true,
      },
    },
  )
  await screen.getByRole('button', { name: 'Settings', exact: true }).click()
  const voice = screen.getByRole('combobox', { name: 'Voice', exact: true })
  await expect.element(voice).toHaveTextContent('Custom voice')
  const input = screen.getByRole('textbox', { name: 'Voice ID', exact: true })
  await expect.element(input).toHaveValue('cloned-voice-id')

  await screen.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.element(screen.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled()
  await expect
    .poll(() => fake.console.agent.byAgentId.textToAudio.post)
    .toHaveBeenCalledExactlyOnceWith({
      params: { agent_id: agentId },
      body: { streaming: true, voice: 'cloned-voice-id', text: 'Hello, Dify!' },
    })
  await screen.getByRole('button', { name: 'Pause', exact: true }).click()

  await voice.click()
  await screen.getByRole('option', { name: 'Echo', exact: true }).click()
  await expect.element(voice).toHaveTextContent('Echo')
  await expect.element(input).not.toBeInTheDocument()
  expect(store.getState().features.text2speech).toEqual({
    enabled: true,
    language: 'en-US',
    voice: 'echo',
    customVoice: false,
  })
})

it('does not save a custom voice when a preset is chosen during verification', async () => {
  const Route = routeTo({ appId })
  const { screen, store } = await renderFeature(
    <Route>
      <Settings />
    </Route>,
    { text2speech: { enabled: true, language: 'en-US', voice: 'alloy' } },
  )
  await screen.getByRole('button', { name: 'Settings', exact: true }).click()
  const voice = screen.getByRole('combobox', { name: 'Voice', exact: true })
  await voice.click()
  await screen.getByRole('option', { name: 'Custom voice', exact: true }).click()
  const pending = hold(fake.console.apps.byAppId.textToAudio.post)
  await screen.getByRole('textbox', { name: 'Voice ID', exact: true }).fill('cloned-voice-id')
  await screen.getByRole('button', { name: 'Verify and use', exact: true }).click()
  await pending.arrived
  await voice.click()
  await screen.getByRole('option', { name: 'Echo', exact: true }).click()
  pending.resolve(new Blob(['audio']))
  await expect.element(voice).toHaveTextContent('Echo')
  await screen.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
  expect(store.getState().features.text2speech).toMatchObject({ voice: 'echo', customVoice: false })
})

it('keeps voices unloaded without a route identity and honors a disabled settings trigger', async () => {
  const Route = routeTo({})
  const { screen, rerender } = await renderFeature(
    <Route>
      <Settings />
    </Route>,
    { text2speech: { enabled: true } },
  )
  const trigger = screen.getByRole('button', { name: 'Settings', exact: true })
  await trigger.click()
  await expect
    .element(screen.getByRole('combobox', { name: 'Voice', exact: true }))
    .toHaveTextContent('Please select')
  expect(fake.console.apps.byAppId.textToAudio.voices.get).not.toHaveBeenCalled()
  expect(fake.console.agent.byAgentId.textToAudio.voices.get).not.toHaveBeenCalled()
  await screen.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()
  await rerender(
    <Route>
      <Settings disabled />
    </Route>,
  )
  await expect.element(trigger).toBeDisabled()
  await userEvent.keyboard('{Enter}')
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
})
