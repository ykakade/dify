import type { ConsoleHumanInputFormDefinitionResponse } from '@dify/contracts/api/console/form/types.gen'
import type { consoleClient } from '@/service/console'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BackstageHumanInputForm from '../backstage-form'

type SubmitInput = Parameters<typeof consoleClient.form.humanInput.byFormToken.post>[0]

const { fetchForm, submitForm, fetchV2Form, submitV2Form, fetchProfile, logout, deployment } =
  vi.hoisted(() => ({
    fetchForm: vi.fn<(token: string) => Promise<ConsoleHumanInputFormDefinitionResponse>>(),
    submitForm: vi.fn<(input: SubmitInput) => Promise<Record<string, unknown>>>(),
    fetchV2Form: vi.fn(),
    submitV2Form: vi.fn(),
    fetchProfile: vi.fn<typeof consoleClient.account.profile.get>(),
    logout: vi.fn<() => ReturnType<typeof consoleClient.logout.post>>(),
    deployment: { basePath: '' },
  }))

// Load the real code-split renderer before assertions start their interaction deadlines.
beforeAll(async () => {
  await import('@/app/components/base/markdown/streamdown-wrapper')
})

vi.mock('@/service/console', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/service/console')>()
  const { withConsoleClientResponses, withConsoleResponses } =
    await import('@/test/console/service-responses')
  return {
    ...actual,
    consoleClient: withConsoleClientResponses(actual.consoleClient, {
      'account.profile.get': fetchProfile,
    }),
    consoleQuery: withConsoleResponses(actual.consoleQuery, {
      'logout.post': () => logout(),
      'form.humanInput.byFormToken.get': (input: { params: { form_token: string } }) =>
        fetchForm(input.params.form_token),
      'form.humanInput.byFormToken.post': (input: SubmitInput) => submitForm(input),
      'form.humanInput.v2.byFormToken.get': fetchV2Form,
      'form.humanInput.v2.byFormToken.post': submitV2Form,
    }),
  }
})

vi.mock('@/app/components/base/amplitude/utils', () => ({ resetUser: vi.fn() }))

vi.mock('@/utils/var', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/var')>()),
  get basePath() {
    return deployment.basePath
  },
}))

vi.mock('@/hooks/use-document-title', () => ({ default: vi.fn() }))

const createDefinition = (
  overrides: Partial<ConsoleHumanInputFormDefinitionResponse> = {},
): ConsoleHumanInputFormDefinitionResponse => ({
  form_content: '# Review {{#start.title#}}\n\n{{#$output.response#}}',
  rendered_content: '# Review the refund\n\n{{#$output.response#}}',
  inputs: [
    {
      type: 'paragraph',
      output_variable_name: 'response',
      default: { type: 'variable', selector: ['start', 'notes'], value: '' },
    },
  ],
  default_values: { response: 'Notes from the workflow' },
  user_actions: [
    { id: 'approve', title: 'Approve', button_style: 'primary' },
    { id: 'reject', title: 'Reject', button_style: 'default' },
  ],
  node_title: 'Refund review',
  display_in_ui: false,
  expiration_time: Math.floor(Date.now() / 1000) + 3600,
  ...overrides,
})

const forbidden = { status: 403, data: { body: { code: 'forbidden' } } }

const renderForm = (formToken = 'backstage-token') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BackstageHumanInputForm formToken={formToken} />
    </QueryClientProvider>,
  )

describe('BackstageHumanInputForm', () => {
  beforeEach(() => {
    fetchForm.mockReset().mockResolvedValue(createDefinition())
    submitForm.mockReset().mockResolvedValue({})
    fetchV2Form.mockReset()
    submitV2Form.mockReset()
    fetchProfile.mockReset().mockResolvedValue({
      id: 'member-account',
      name: 'Workspace Member',
      email: 'member@example.com',
      avatar: '',
      avatar_url: null,
      is_password_set: true,
    })
    logout.mockReset().mockResolvedValue({ result: 'success' })
    deployment.basePath = ''
  })

  afterEach(() => vi.restoreAllMocks())

  it('reads and submits a V1 form through the Console API', async () => {
    const user = userEvent.setup()
    const publicRequest = vi.spyOn(globalThis, 'fetch')
    renderForm()

    expect(await screen.findByRole('heading', { name: 'Review the refund' })).toBeInTheDocument()
    const response = screen.getByRole('textbox')
    expect(response).toHaveValue('Notes from the workflow')
    expect(fetchForm).toHaveBeenCalledExactlyOnceWith('backstage-token')

    await user.clear(response)
    await user.type(response, 'Approved by an admin')
    await user.click(screen.getByRole('button', { name: 'Approve' }))

    expect(await screen.findByText('share.humanInput.thanks')).toBeInTheDocument()
    expect(submitForm).toHaveBeenCalledExactlyOnceWith({
      params: { form_token: 'backstage-token' },
      body: { inputs: { response: 'Approved by an admin' }, action: 'approve' },
    })
    expect(fetchV2Form).not.toHaveBeenCalled()
    expect(submitV2Form).not.toHaveBeenCalled()
    expect(publicRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['a member without the owner or admin role', forbidden],
    ['a token from another workspace', { status: 404, data: { body: { code: 'not_found' } } }],
  ])('offers to switch account for %s', async (_, error) => {
    fetchForm.mockRejectedValue(error)
    renderForm()

    expect(await screen.findByText('share.humanInput.unavailableTitle')).toBeInTheDocument()
    expect(
      await screen.findByText('share.humanInput.currentAccount:{"name":"Workspace Member"}'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(submitForm).not.toHaveBeenCalled()
    expect(fetchV2Form).not.toHaveBeenCalled()
    expect(submitV2Form).not.toHaveBeenCalled()
  })

  it('offers to switch account when the role is lost before submission', async () => {
    const user = userEvent.setup()
    submitForm.mockRejectedValue(
      new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }),
    )
    renderForm()

    await user.click(await screen.findByRole('button', { name: 'Approve' }))

    expect(await screen.findByText('share.humanInput.unavailableTitle')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it.each(['', '/console'])(
    'returns to the Backstage page after switching account with base path "%s"',
    async (basePath) => {
      const user = userEvent.setup()
      const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
      deployment.basePath = basePath
      fetchForm.mockRejectedValue(forbidden)
      const formToken = 'approval/request?待办+1'
      renderForm(formToken)

      await user.click(
        await screen.findByRole('button', { name: 'share.humanInput.switchAccount' }),
      )

      const returnPath = `${basePath}/human-input/backstage/${encodeURIComponent(formToken)}`
      await waitFor(() =>
        expect(replace).toHaveBeenCalledExactlyOnceWith(
          `${basePath}/signin?redirect_url=${encodeURIComponent(returnPath)}`,
        ),
      )
    },
  )

  it.each([
    ['human_input_form_submitted', 'share.humanInput.completed'],
    ['human_input_form_expired', 'share.humanInput.expired'],
  ])('shows the final state when opening a form with %s', async (code, message) => {
    fetchForm.mockRejectedValue({ status: 412, data: { body: { code } } })
    renderForm()

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'share.humanInput.switchAccount' }),
    ).not.toBeInTheDocument()
  })

  it('shows the final state when another recipient submits first', async () => {
    const user = userEvent.setup()
    submitForm.mockRejectedValue({
      status: 412,
      data: { body: { code: 'human_input_form_submitted' } },
    })
    renderForm()

    await user.click(await screen.findByRole('button', { name: 'Reject' }))

    expect(await screen.findByText('share.humanInput.completed')).toBeInTheDocument()
  })

  it('keeps edited input after a temporary failure and allows retry', async () => {
    const user = userEvent.setup()
    submitForm.mockRejectedValueOnce({ status: 500 })
    renderForm()

    const response = await screen.findByRole('textbox')
    await user.clear(response)
    await user.type(response, 'Keep these notes')
    await user.click(screen.getByRole('button', { name: 'Approve' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('share.humanInputV2.unknownError')
    expect(response).toHaveValue('Keep these notes')
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('share.humanInput.thanks')).toBeInTheDocument()
    expect(submitForm).toHaveBeenCalledTimes(2)
  })
})
