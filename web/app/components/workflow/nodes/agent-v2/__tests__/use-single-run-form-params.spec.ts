// @vitest-environment node

import type { AgentV2NodeType } from '../types'
import { BlockEnum, InputVarType } from '@/app/components/workflow/types'
import getAgentV2SingleRunFormParams from '../use-single-run-form-params'

describe('Agent V2 single-run form dependencies', () => {
  // spec: agent-v2-workflow-execution/reference-system-variables-in-routes-only
  it.each([true, false])('reads task markers and enabled route conditions (%s)', (enabled) => {
    const payload: AgentV2NodeType = {
      type: BlockEnum.Agent,
      agent_node_kind: 'dify_agent',
      version: '2',
      title: 'Agent',
      desc: '',
      agent_task: [
        '{{# producer . report . summary #}}',
        '{{#1794973025371.sys.files#}}',
        '{{#sys.user_id#}} {{#sys.query#}} {{#sys.files#}} {{#env.secret#}} {{#conversation.state#}} {{#rag.result#}}',
        '{{#current.value#}} {{#last_run.value#}} {{#error_message.text#}} {{#$output.text#}}',
        '{{#single#}} [§node_output:old.output:LEGACY§]',
      ].join(' '),
      agent_output_routes: {
        enabled,
        routes: [
          { id: 'one', name: 'Use {{#producer.report.summary#}} for {{#sys.query#}}' },
          { id: 'two', name: '{{#env.threshold#}} {{#invalid.-field#}} {{# ignored.field #}}' },
        ],
      },
    }
    const getInputVarsFromSelectors = vi.fn(() => [
      {
        label: 'Summary',
        variable: '#producer.report.summary#',
        type: InputVarType.textInput,
        required: true,
      },
    ])

    const result = getAgentV2SingleRunFormParams({
      payload,
      getInputVarsFromSelectors,
      runInputData: {},
      setRunInputData: vi.fn(),
    })

    expect(getInputVarsFromSelectors).toHaveBeenCalledExactlyOnceWith(
      [
        ['producer', 'report', 'summary'],
        ['1794973025371', 'sys', 'files'],
        ...(enabled
          ? [
              ['producer', 'report', 'summary'],
              ['sys', 'query'],
              ['env', 'threshold'],
            ]
          : []),
      ],
      true,
    )
    expect(result.getDependentVars()).toEqual([['producer', 'report', 'summary']])
  })

  it('asks for the variables bound to tool parameters', () => {
    const target = {
      provider_type: 'api' as const,
      provider_id: 'grades',
      tool_name: 'lookup_grades',
    }
    const getInputVarsFromSelectors = vi.fn(() => [])

    getAgentV2SingleRunFormParams({
      payload: {
        type: BlockEnum.AgentV2,
        agent_node_kind: 'dify_agent',
        version: '2',
        title: 'Agent',
        desc: '',
        agent_task: 'Summarize {{#producer.report#}}',
        agent_tool_parameter_bindings: [
          { ...target, parameter_name: 'student_id', value_selector: ['start', 'student_id'] },
          { ...target, parameter_name: 'term', value_selector: [] },
        ],
      },
      getInputVarsFromSelectors,
      runInputData: {},
      setRunInputData: vi.fn(),
    })

    expect(getInputVarsFromSelectors).toHaveBeenCalledExactlyOnceWith(
      [
        ['producer', 'report'],
        ['start', 'student_id'],
      ],
      true,
    )
  })
})
