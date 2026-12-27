import type {
  AgentSoulConfig,
  WorkflowAgentComposerResponse,
} from '@dify/contracts/api/console/apps/types.gen'
import type { ToolParameter } from '@dify/contracts/api/console/workspaces/types.gen'
import type { ReactFlowInstance } from 'reactflow'
import type { AgentV2NodeType } from '../../types'
import ReactFlow, { ReactFlowProvider, useNodes, useReactFlow } from 'reactflow'
import { render } from 'vitest-browser-react'
import {
  createEdge,
  createNode,
  createStartNode,
} from '@/app/components/workflow/__tests__/fixtures'
import { EditorResourceScope } from '@/app/components/workflow/editor-resource/provider'
import {
  createHooksStore,
  fullWorkflowAccessControl,
  HooksStoreContext,
} from '@/app/components/workflow/hooks-store/store'
import { createWorkflowStore, WorkflowContext } from '@/app/components/workflow/store/workflow'
import { BlockEnum, InputVarType } from '@/app/components/workflow/types'
import { consoleQuery } from '@/service/console'
import { TEST_AGENT_ID, TEST_APP_ID } from '@/test/console/ids'
import { createConsoleQueryWrapper } from '@/test/console/query-data'
import { createToolProviderFixture } from '@/test/console/tool-provider-fixture'
import { seedToolProviders } from '@/test/console/tool-providers'
import { apiError, setupFakeApi } from '@/test/fake-api'
import { AgentToolParameterBindings } from '../agent-tool-parameter-bindings'

const prefix = 'workflowAgent.nodes.agent.toolParameterBindings'
const target = {
  provider_type: 'api' as const,
  provider_id: 'grades',
  tool_name: 'lookup_grades',
}
const studentBinding = { ...target, parameter_name: 'student_id', value_selector: [] }

const createParameter = (
  name: string,
  label: string,
  type: ToolParameter['type'],
): ToolParameter => ({ name, label: { en_US: label }, type, form: 'llm', required: true })

const createTool = (name: string, label: string, parameters: ToolParameter[]) => ({
  name,
  author: 'School',
  label: { en_US: label },
  description: { en_US: label },
  parameters,
})

const createComposer = (
  difyTools: NonNullable<AgentSoulConfig['tools']>['dify_tools'],
  agentId = TEST_AGENT_ID,
): WorkflowAgentComposerResponse => ({
  variant: 'workflow',
  agent_soul: { tools: { dify_tools: difyTools } },
  binding: {
    id: 'binding-1',
    binding_type: 'roster_agent',
    agent_id: agentId,
    node_id: 'agent-node',
    workflow_id: 'workflow-1',
  },
  node_job: {},
  save_options: [],
  soul_lock: { locked: false },
})

const gradeTools = [{ ...target, credential_type: 'unauthorized' as const }]

const composerHandlers = (get: () => WorkflowAgentComposerResponse) => ({
  console: {
    apps: {
      byAppId: { workflows: { draft: { nodes: { byNodeId: { agentComposer: { get } } } } } },
    },
  },
})
const fake = setupFakeApi(composerHandlers(() => createComposer(gradeTools)))

async function setup(nodeData: Partial<AgentV2NodeType> = {}, canEdit = true) {
  const { queryClient, wrapper: QueryProvider } = createConsoleQueryWrapper()
  onTestFinished(() => queryClient.clear())
  seedToolProviders(queryClient, {
    builtInTools: [],
    customTools: [
      createToolProviderFixture({
        id: 'grades',
        name: 'grades',
        type: 'api',
        label: { en_US: 'Grades' },
        tools: [
          createTool('lookup_grades', 'Look up grades', [
            createParameter('student_id', 'Student ID', 'string'),
            createParameter('year', 'Year', 'number'),
            createParameter('transcript', 'Transcript', 'file'),
          ]),
          createTool('delete_grades', 'Delete grades', [
            createParameter('reason', 'Reason', 'string'),
          ]),
        ],
      }),
    ],
    workflowTools: [],
    mcpTools: [],
  })
  queryClient.setQueryData(consoleQuery.spec.schemaDefinitions.get.queryKey(), [])
  const store = createWorkflowStore({})
  const hooksStore = createHooksStore({
    accessControl: { ...fullWorkflowAccessControl, canEdit },
    doSyncWorkflowDraft: async () => {},
  })
  const data: AgentV2NodeType = {
    title: 'Agent',
    desc: '',
    type: BlockEnum.AgentV2,
    agent_binding: { binding_type: 'roster_agent', agent_id: TEST_AGENT_ID },
    agent_node_kind: 'dify_agent',
    version: '2',
    ...nodeData,
  }
  const nodes = [
    createStartNode({
      id: 'start',
      data: {
        title: 'Start',
        variables: [
          {
            variable: 'student_id',
            label: 'Student',
            type: InputVarType.textInput,
            required: true,
          },
          { variable: 'is_adult', label: 'Adult', type: InputVarType.checkbox, required: true },
        ],
      },
    }),
    createNode({ id: 'agent-node', data }),
  ]
  const edges = [createEdge({ source: 'start', target: 'agent-node' })]
  let flow: ReactFlowInstance<AgentV2NodeType>
  function Section() {
    flow = useReactFlow<AgentV2NodeType>()
    const node = useNodes<AgentV2NodeType>().find((node) => node.id === 'agent-node')
    return node ? <AgentToolParameterBindings id={node.id} data={node.data} /> : null
  }
  const screen = await render(
    <QueryProvider>
      <EditorResourceScope
        resource={{
          kind: 'app',
          collaborationEnabled: false,
          appId: TEST_APP_ID,
          mode: 'workflow',
        }}
      >
        <WorkflowContext value={store}>
          <HooksStoreContext value={hooksStore}>
            <ReactFlowProvider>
              <div hidden>
                <ReactFlow defaultNodes={nodes} defaultEdges={edges} />
              </div>
              <Section />
            </ReactFlowProvider>
          </HooksStoreContext>
        </WorkflowContext>
      </EditorResourceScope>
    </QueryProvider>,
  )
  return {
    screen,
    add: screen.getByRole('button', { name: `${prefix}.add` }),
    getBindings: () => flow.getNode('agent-node')!.data.agent_tool_parameter_bindings,
  }
}

// spec: agent-v2-workflow-execution/bind-a-tool-parameter-in-the-agent-node
it('binds a parameter of an Agent tool to an upstream variable and removes it', async () => {
  const { screen, add, getBindings } = await setup()
  await add.click()

  // The menu offers the Agent's own tools only, without values a variable cannot supply.
  await expect.element(screen.getByRole('menuitem', { name: /Student ID/ })).toBeVisible()
  await expect.element(screen.getByRole('menuitem', { name: /Year/ })).toBeVisible()
  await expect.element(screen.getByRole('menuitem', { name: /Transcript/ })).not.toBeInTheDocument()
  await expect.element(screen.getByRole('menuitem', { name: /Reason/ })).not.toBeInTheDocument()

  await screen.getByRole('menuitem', { name: /Student ID/ }).click()
  const row = screen.getByRole('listitem', { name: 'Look up grades / Student ID' })
  await expect.element(row).toBeVisible()
  await expect.poll(getBindings).toEqual([studentBinding])

  await row.getByTestId('var-reference-picker-trigger').click()
  await expect.element(screen.getByText('is_adult')).not.toBeInTheDocument()
  await screen.getByText('student_id').click()
  await expect
    .poll(getBindings)
    .toEqual([{ ...studentBinding, value_selector: ['start', 'student_id'] }])

  await row
    .getByRole('button', { name: 'common.operation.remove Look up grades / Student ID' })
    .click()
  await expect.element(row).not.toBeInTheDocument()
  expect(getBindings()).toEqual([])
})

it('offers each parameter once', async () => {
  const { screen, add } = await setup({ agent_tool_parameter_bindings: [studentBinding] })
  await add.click()

  await expect.element(screen.getByRole('menuitem', { name: /Year/ })).toBeVisible()
  await expect.element(screen.getByRole('menuitem', { name: /Student ID/ })).not.toBeInTheDocument()
})

it('loads the tools again after a failure', async () => {
  fake.use(
    composerHandlers(() => {
      throw apiError({ status: 500, message: 'Unavailable' })
    }),
  )
  const { screen, add } = await setup()
  await add.click()
  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('workflowAgent.nodes.agent.roster.loadFailed')

  fake.use(composerHandlers(() => createComposer(gradeTools)))
  await screen.getByRole('menuitem', { name: 'common.operation.retry' }).click()
  await expect.element(screen.getByRole('menuitem', { name: /Student ID/ })).toBeVisible()
})

it('does not offer the tools of an Agent the node no longer uses', async () => {
  fake.use(
    composerHandlers(() => createComposer(gradeTools, '00000000-0000-4000-8000-000000000002')),
  )
  const { screen, add } = await setup()
  await add.click()

  await expect.element(screen.getByRole('alert')).toBeVisible()
  await expect.element(screen.getByRole('menuitem', { name: /Student ID/ })).not.toBeInTheDocument()
})

it('shows the bindings without edit controls in a read-only canvas', async () => {
  const { screen, add } = await setup(
    {
      agent_tool_parameter_bindings: [
        { ...studentBinding, value_selector: ['start', 'student_id'] },
      ],
    },
    false,
  )

  const row = screen.getByRole('listitem', { name: 'Look up grades / Student ID' })
  await expect.element(row).toBeVisible()
  await expect.element(row.getByText('student_id')).toBeVisible()
  await expect.element(add).not.toBeInTheDocument()
  await expect.element(row.getByRole('button', { name: /remove/ })).not.toBeInTheDocument()
})
