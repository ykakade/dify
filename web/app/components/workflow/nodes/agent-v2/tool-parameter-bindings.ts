import type {
  AgentSoulConfig,
  WorkflowToolParameterBinding,
} from '@dify/contracts/api/console/apps/types.gen'
import type { Tool, ToolParameter } from '@/app/components/tools/types'
import type { ToolWithProvider, ValueSelector, Var } from '@/app/components/workflow/types'
import { VarType } from '@/app/components/workflow/types'

type SoulDifyTool = NonNullable<NonNullable<AgentSoulConfig['tools']>['dify_tools']>[number]

export type ToolParameterTarget = Omit<WorkflowToolParameterBinding, 'value_selector'>

export type ToolParameterDeclaration = {
  provider?: ToolWithProvider
  tool?: Tool
  parameter?: ToolParameter
}

export type BindableToolParameter = ToolParameterDeclaration & {
  target: ToolParameterTarget
  parameter: ToolParameter
  tool: Tool
}

// The runtime rejects these because a workflow variable cannot represent them safely.
const unbindableParameterTypes = new Set([
  'file',
  'files',
  'system-files',
  'secret-input',
  'model-selector',
  'app-selector',
])

const fileVariableTypes = new Set<VarType>([VarType.file, VarType.arrayFile])
const textVariableTypes = new Set<VarType>([VarType.string, VarType.number, VarType.secret])
const textListVariableTypes = new Set<VarType>([VarType.array, VarType.arrayString])
const arrayVariableTypes = new Set<VarType>([
  VarType.array,
  VarType.arrayString,
  VarType.arrayNumber,
  VarType.arrayObject,
  VarType.arrayBoolean,
  VarType.arrayAny,
])

export const getToolParameterKey = (target: ToolParameterTarget) =>
  JSON.stringify([
    target.provider_type,
    target.provider_id,
    target.tool_name,
    target.parameter_name,
  ])

export const isCompleteToolParameterBinding = (
  binding: WorkflowToolParameterBinding,
): binding is WorkflowToolParameterBinding & { value_selector: ValueSelector } =>
  (binding.value_selector?.length ?? 0) >= 2 &&
  !!binding.value_selector?.every((part) => part.trim())

export const getToolParameterBindingSelectors = (
  bindings: WorkflowToolParameterBinding[] | undefined,
): ValueSelector[] =>
  (bindings ?? []).filter(isCompleteToolParameterBinding).map((binding) => binding.value_selector)

/** Points every binding that reads `oldSelector` at `newSelector`; an empty one unsets it. */
export const replaceToolParameterBindingSelector = (
  bindings: WorkflowToolParameterBinding[] | undefined,
  oldSelector: ValueSelector,
  newSelector: ValueSelector,
) =>
  bindings?.map((binding) =>
    binding.value_selector?.join('.') === oldSelector.join('.')
      ? { ...binding, value_selector: newSelector }
      : binding,
  )

export function canBindVariableToToolParameter(variable: Var, parameter?: ToolParameter) {
  if (fileVariableTypes.has(variable.type)) return false

  switch (parameter?.type) {
    case undefined:
    case 'any':
      return true
    case 'number':
      return variable.type === VarType.number || variable.type === VarType.integer
    case 'boolean':
    case 'checkbox':
      return variable.type === VarType.boolean
    case 'object':
      return variable.type === VarType.object
    case 'array':
      return arrayVariableTypes.has(variable.type)
    case 'select':
    case 'dynamic-select':
      return (parameter.multiple ? textListVariableTypes : textVariableTypes).has(variable.type)
    default:
      return textVariableTypes.has(variable.type)
  }
}

export function getToolParameterDeclaration(
  target: ToolParameterTarget,
  providerById: Map<string, ToolWithProvider>,
): ToolParameterDeclaration {
  const provider = providerById.get(target.provider_id)
  const tool = provider?.tools.find((item) => item.name === target.tool_name)
  const parameter = tool?.parameters?.find((item) => item.name === target.parameter_name)
  return { provider, tool, parameter }
}

/** Lists the parameters a workflow variable can fill on the tools this Agent may call. */
export function getBindableToolParameters(
  soulTools: SoulDifyTool[],
  providerById: Map<string, ToolWithProvider>,
): BindableToolParameter[] {
  const enabledTools = soulTools.filter((tool) => tool.enabled !== false)
  const getProviderId = (tool: SoulDifyTool) =>
    tool.provider_id || `${tool.plugin_id}/${tool.provider}`
  const configured = new Set(
    enabledTools.map((tool) =>
      JSON.stringify([tool.provider_type, getProviderId(tool), tool.tool_name]),
    ),
  )

  return enabledTools.flatMap((soulTool) => {
    const providerType = soulTool.provider_type
    const providerId = getProviderId(soulTool)
    const provider = providerById.get(providerId)
    const tools = (provider?.tools ?? []).filter((tool) =>
      soulTool.tool_name
        ? tool.name === soulTool.tool_name
        : !configured.has(JSON.stringify([providerType, providerId, tool.name])),
    )

    return tools.flatMap((tool) => {
      const isResearchTool =
        providerType === 'builtin' &&
        providerId === 'knowledge_fs' &&
        tool.name === 'create_research_task'
      return (tool.parameters ?? [])
        .filter(
          (parameter) =>
            !unbindableParameterTypes.has(parameter.type) &&
            // The Agent's own knowledge base settings choose the research resource.
            !(isResearchTool && parameter.name === 'resource'),
        )
        .map((parameter) => ({
          provider,
          tool,
          parameter,
          target: {
            provider_type: providerType,
            provider_id: providerId,
            tool_name: tool.name,
            parameter_name: parameter.name,
          },
        }))
    })
  })
}
