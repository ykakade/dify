import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from '@/app/notifications'
import { AgentPermission } from '@/features/agent-v2/acl'
import { createMutationInvalidation } from '@/service/console/mutation-invalidation'
import { createQueryClientWrapper } from '@/test/console/query-client'
import { createConsoleQueryClient, seedSystemFeatures } from '@/test/console/query-data'
import { createAgentFixture } from '@/test/fixtures/agent'
import { ConversationVersionSetting } from '../conversation-version-setting'

const mocks = vi.hoisted(() => ({
  getAgent: vi.fn(),
  getPolicy: vi.fn(),
  putPolicy: vi.fn(),
}))

vi.mock('@/app/notifications', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/service/console', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/service/console')>()
  const { withConsoleResponses } = await import('@/test/console/service-responses')
  return {
    ...actual,
    consoleQuery: withConsoleResponses(actual.consoleQuery, {
      'agent.byAgentId.get': mocks.getAgent,
      'agent.byAgentId.conversationVersion.get': mocks.getPolicy,
      'agent.byAgentId.conversationVersion.put': mocks.putPolicy,
    }),
  }
})

const switchName = 'agentV2.agentDetail.access.conversationVersion.title'

function renderSetting() {
  const queryClient = createConsoleQueryClient({ invalidation: createMutationInvalidation() })
  seedSystemFeatures(queryClient, { rbac_enabled: true })
  render(<ConversationVersionSetting agentId="agent-1" />, {
    wrapper: createQueryClientWrapper(queryClient),
  })
}

describe('ConversationVersionSetting', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getAgent.mockResolvedValue(
      createAgentFixture({ id: 'agent-1', permission_keys: Object.values(AgentPermission) }),
    )
    mocks.getPolicy.mockResolvedValue({ follow_latest: false })
  })

  it('turns the setting on and shows the saved value', async () => {
    mocks.getPolicy
      .mockResolvedValueOnce({ follow_latest: false })
      // The background refresh after the write has not answered yet.
      .mockReturnValue(new Promise(() => {}))
    mocks.putPolicy.mockResolvedValue({ follow_latest: true })
    renderSetting()
    const toggle = screen.getByRole('switch', { name: switchName })
    await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
    expect(toggle).not.toBeChecked()

    await userEvent.click(toggle)

    await waitFor(() => expect(toggle).toBeChecked())
    expect(mocks.putPolicy).toHaveBeenCalledWith({
      params: { agent_id: 'agent-1' },
      body: { follow_latest: true },
    })
  })

  it('keeps the saved value and reports the error when the change fails', async () => {
    mocks.putPolicy.mockRejectedValue(new Error('Update refused'))
    renderSetting()
    const toggle = screen.getByRole('switch', { name: switchName })
    await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))

    await userEvent.click(toggle)

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Update refused'))
    expect(toggle).not.toBeChecked()
  })

  it('shows the value but does not let a viewer change it', async () => {
    mocks.getAgent.mockResolvedValue(createAgentFixture({ id: 'agent-1', permission_keys: [] }))
    mocks.getPolicy.mockResolvedValue({ follow_latest: true })
    renderSetting()
    const toggle = screen.getByRole('switch', { name: switchName })
    await waitFor(() => expect(toggle).toBeChecked())

    await userEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    expect(mocks.putPolicy).not.toHaveBeenCalled()
  })
})
