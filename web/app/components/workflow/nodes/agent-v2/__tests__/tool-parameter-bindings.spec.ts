// @vitest-environment node

import type { ToolParameter } from '@/app/components/tools/types'
import type { ToolWithProvider } from '@/app/components/workflow/types'
import { VarType } from '@/app/components/workflow/types'
import {
  canBindVariableToToolParameter,
  getBindableToolParameters,
} from '../tool-parameter-bindings'

const text = (value: string) => ({ en_US: value, zh_Hans: value })
const createParameter = (name: string, type = 'string', multiple = false): ToolParameter => ({
  name,
  type,
  multiple,
  label: text(name),
  human_description: text(name),
  form: 'llm',
  llm_description: name,
  required: false,
})
const createProvider = (
  id: string,
  type: ToolWithProvider['type'],
  tools: Record<string, ToolParameter[]>,
): ToolWithProvider => ({
  id,
  name: id,
  type,
  author: 'Dify',
  description: text(id),
  label: text(id),
  icon: '',
  team_credentials: {},
  is_team_authorization: true,
  allow_delete: false,
  labels: [],
  meta: { version: '1.0.0' },
  tools: Object.entries(tools).map(([name, parameters]) => ({
    name,
    author: 'Dify',
    label: text(name),
    description: text(name),
    labels: [],
    parameters,
    output_schema: {},
  })),
})
const listNames = (...args: Parameters<typeof getBindableToolParameters>) =>
  getBindableToolParameters(...args).map(
    ({ target }) => `${target.provider_id}:${target.tool_name}.${target.parameter_name}`,
  )

describe('getBindableToolParameters', () => {
  it('expands a whole provider without repeating a tool configured on its own', () => {
    const provider = createProvider('acme/search/web', 'builtin', {
      find: [createParameter('query')],
      fetch: [createParameter('url')],
    })
    const source = {
      provider_type: 'plugin' as const,
      plugin_id: 'acme/search',
      provider: 'web',
      credential_type: 'unauthorized' as const,
    }

    expect(
      listNames([{ ...source, tool_name: 'find' }, source], new Map([[provider.id, provider]])),
    ).toEqual(['acme/search/web:find.query', 'acme/search/web:fetch.url'])
  })

  it('omits disabled tools, unknown providers, and values a variable cannot supply', () => {
    const provider = createProvider('knowledge_fs', 'builtin', {
      create_research_task: [
        createParameter('resource'),
        createParameter('question'),
        createParameter('token', 'secret-input'),
        createParameter('model', 'model-selector'),
        createParameter('attachments', 'files'),
      ],
      list_spaces: [createParameter('resource')],
      purge: [createParameter('reason')],
    })
    const source = { provider_type: 'builtin' as const, provider_id: 'knowledge_fs' }

    expect(
      listNames(
        [
          { ...source, tool_name: 'create_research_task' },
          { ...source, tool_name: 'list_spaces' },
          { ...source, tool_name: 'purge', enabled: false },
          { provider_type: 'api', provider_id: 'removed', tool_name: 'call' },
        ],
        new Map([[provider.id, provider]]),
      ),
    ).toEqual(['knowledge_fs:create_research_task.question', 'knowledge_fs:list_spaces.resource'])
  })
})

it.each([
  { parameter: createParameter('p'), accepted: ['string', 'number', 'secret'] },
  { parameter: createParameter('p', 'number'), accepted: ['number', 'integer'] },
  { parameter: createParameter('p', 'boolean'), accepted: ['boolean'] },
  { parameter: createParameter('p', 'object'), accepted: ['object'] },
  { parameter: createParameter('p', 'select', true), accepted: ['array', 'array[string]'] },
  {
    parameter: createParameter('p', 'array'),
    accepted: [
      'array',
      'array[string]',
      'array[number]',
      'array[object]',
      'array[boolean]',
      'array[any]',
    ],
  },
  {
    parameter: createParameter('p', 'any'),
    accepted: Object.values(VarType).filter((type) => !['file', 'array[file]'].includes(type)),
  },
])(
  'offers only variables a $parameter.type parameter (multiple: $parameter.multiple) can take',
  ({ parameter, accepted }) => {
    const types = Object.values(VarType).filter((type) =>
      canBindVariableToToolParameter({ variable: 'value', type }, parameter),
    )
    expect([...types].sort()).toEqual([...accepted].sort())
  },
)
