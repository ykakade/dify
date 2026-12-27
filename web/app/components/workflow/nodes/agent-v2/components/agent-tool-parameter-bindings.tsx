import type { WorkflowToolParameterBinding } from '@dify/contracts/api/console/apps/types.gen'
import type { AgentV2NodeType } from '../types'
import type { NodeProps } from '@/app/components/workflow/types'
import type { AgentToolProviderCatalog } from '@/features/agent-v2/tool-provider-catalog'
import { IconButton } from '@langgenius/dify-ui/icon-button'
import {
  Menu,
  MenuContent,
  MenuEmpty,
  MenuFilterProvider,
  MenuInput,
  MenuInputGroup,
  MenuItem,
  MenuList,
  MenuTrigger,
} from '@langgenius/dify-ui/menu'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { useNodeDataUpdate } from '@/app/components/workflow/hooks/use-node-data-update'
import { useNodesReadOnly } from '@/app/components/workflow/hooks/use-workflow'
import {
  useWorkflowHistory,
  WorkflowHistoryEvent,
} from '@/app/components/workflow/hooks/use-workflow-history'
import { useGetLanguage } from '@/context/language'
import {
  getLocalizedText,
  useAgentToolProviderCatalog,
} from '@/features/agent-v2/tool-provider-catalog'
import VarReferencePicker from '../../_base/components/variable/var-reference-picker'
import { useWorkflowInlineAgentDetail } from '../hooks'
import {
  canBindVariableToToolParameter,
  getBindableToolParameters,
  getToolParameterDeclaration,
  getToolParameterKey,
} from '../tool-parameter-bindings'

type AddBindingMenuContentProps = {
  nodeId: string
  agentId: string
  bindings: WorkflowToolParameterBinding[]
  catalog: AgentToolProviderCatalog
  onAdd: (binding: WorkflowToolParameterBinding) => void
}

/** Mounts with the menu, so a node loads its Agent's tools only when someone adds a binding. */
function AddBindingMenuContent({
  nodeId,
  agentId,
  bindings,
  catalog,
  onAdd,
}: AddBindingMenuContentProps) {
  const { t } = useTranslation(['common', 'workflowAgent'])
  const language = useGetLanguage()
  const query = useWorkflowInlineAgentDetail(nodeId, agentId, { staleTime: 0 })
  // The node can be rebound without changing the query key. Never offer the previous Agent's tools.
  const composer = query.data?.binding?.agent_id === agentId ? query.data : undefined
  const soulTools = composer?.agent_soul.tools?.dify_tools ?? []
  const isCatalogLoading = soulTools.some(
    (tool) =>
      !catalog.resolvedProviderTypes.has(tool.provider_type) &&
      !catalog.failedProviderTypes?.has(tool.provider_type),
  )
  const isLoading = composer ? isCatalogLoading : query.isFetching

  const bound = new Set(bindings.map(getToolParameterKey))
  const options = getBindableToolParameters(soulTools, catalog.providerById).filter(
    ({ target }) => !bound.has(getToolParameterKey(target)),
  )
  const searchLabel = t(($) => $['operation.search'], { ns: 'common' })

  return (
    <>
      <MenuInputGroup>
        <span
          aria-hidden="true"
          className="i-ri-search-line size-4 shrink-0 text-components-input-text-placeholder"
        />
        <MenuInput aria-label={searchLabel} placeholder={searchLabel} />
      </MenuInputGroup>
      {isLoading ? (
        <div role="status" className="px-3 py-2 system-sm-regular text-text-tertiary">
          {t(($) => $.loading, { ns: 'common' })}
        </div>
      ) : composer ? (
        <>
          <MenuEmpty>
            {t(($) => $['nodes.agent.toolParameterBindings.empty'], { ns: 'workflowAgent' })}
          </MenuEmpty>
          <MenuList>
            {options.map(({ target, tool, parameter }) => {
              const toolLabel = getLocalizedText(tool.label, language) ?? tool.name
              const parameterLabel = getLocalizedText(parameter.label, language) ?? parameter.name
              return (
                <MenuItem
                  key={getToolParameterKey(target)}
                  label={`${toolLabel} ${parameterLabel}`}
                  onClick={() => onAdd({ ...target, value_selector: [] })}
                >
                  <span className="min-w-0 grow truncate">{parameterLabel}</span>
                  <span className="max-w-32 shrink-0 truncate system-xs-regular text-text-tertiary">
                    {toolLabel}
                  </span>
                </MenuItem>
              )
            })}
          </MenuList>
        </>
      ) : (
        <>
          <div role="alert" className="px-3 py-2 system-sm-regular text-text-tertiary">
            {t(($) => $['nodes.agent.roster.loadFailed'], { ns: 'workflowAgent' })}
          </div>
          <MenuList>
            <MenuItem closeOnClick={false} onClick={() => void query.refetch()}>
              {t(($) => $['operation.retry'], { ns: 'common' })}
            </MenuItem>
          </MenuList>
        </>
      )}
    </>
  )
}

export function AgentToolParameterBindings({ id, data }: NodeProps<AgentV2NodeType>) {
  const { t } = useTranslation(['workflow', 'workflowAgent', 'common'])
  const language = useGetLanguage()
  const descriptionId = useId()
  const { nodesReadOnly, getNodesReadOnly } = useNodesReadOnly()
  const { handleNodeDataUpdateWithSyncDraft } = useNodeDataUpdate()
  const { saveStateToHistory } = useWorkflowHistory()
  const catalog = useAgentToolProviderCatalog()
  const agentId = data.agent_binding?.agent_id
  const bindings = data.agent_tool_parameter_bindings ?? []

  const update = (next: WorkflowToolParameterBinding[]) => {
    if (getNodesReadOnly()) return

    handleNodeDataUpdateWithSyncDraft({ id, data: { agent_tool_parameter_bindings: next } })
    saveStateToHistory(WorkflowHistoryEvent.NodeChange)
  }

  return (
    <div className="px-4 py-3">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="min-w-0 truncate system-sm-semibold-uppercase text-text-secondary">
          {t(($) => $['nodes.agent.toolParameterBindings.title'], { ns: 'workflow' })}
        </span>
        {!nodesReadOnly && agentId && (
          <MenuFilterProvider>
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    aria-label={t(($) => $['nodes.agent.toolParameterBindings.add'], {
                      ns: 'workflowAgent',
                    })}
                    aria-describedby={descriptionId}
                  >
                    <span aria-hidden="true" className="i-ri-add-line size-4" />
                  </IconButton>
                }
              />
              <MenuContent align="end" className="w-80">
                <AddBindingMenuContent
                  nodeId={id}
                  agentId={agentId}
                  bindings={bindings}
                  catalog={catalog}
                  onAdd={(binding) => update([...bindings, binding])}
                />
              </MenuContent>
            </Menu>
          </MenuFilterProvider>
        )}
      </div>
      <p id={descriptionId} className="mt-1 system-xs-regular text-text-tertiary">
        {t(($) => $['nodes.agent.toolParameterBindings.description'], { ns: 'workflowAgent' })}
      </p>
      {bindings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {bindings.map((binding) => {
            const key = getToolParameterKey(binding)
            const { tool, parameter } = getToolParameterDeclaration(binding, catalog.providerById)
            const toolLabel = getLocalizedText(tool?.label, language) ?? binding.tool_name
            const parameterLabel =
              getLocalizedText(parameter?.label, language) ?? binding.parameter_name
            const name = `${toolLabel} / ${parameterLabel}`
            return (
              <li key={key} aria-label={name}>
                <div className="flex h-6 items-center gap-1">
                  <span className="min-w-0 truncate system-sm-medium text-text-secondary">
                    {parameterLabel}
                  </span>
                  <span className="min-w-0 grow truncate system-xs-regular text-text-tertiary">
                    {toolLabel}
                  </span>
                  {!nodesReadOnly && (
                    <IconButton
                      aria-label={`${t(($) => $['operation.remove'], { ns: 'common' })} ${name}`}
                      tone="destructive"
                      onClick={() =>
                        update(bindings.filter((item) => getToolParameterKey(item) !== key))
                      }
                    >
                      <span aria-hidden="true" className="i-ri-delete-bin-line size-4" />
                    </IconButton>
                  )}
                </div>
                <VarReferencePicker
                  className="w-full"
                  nodeId={id}
                  readonly={nodesReadOnly}
                  value={binding.value_selector ?? []}
                  filterVar={(variable) => canBindVariableToToolParameter(variable, parameter)}
                  onChange={(value) =>
                    update(
                      bindings.map((item) =>
                        getToolParameterKey(item) === key
                          ? { ...item, value_selector: Array.isArray(value) ? value : [] }
                          : item,
                      ),
                    )
                  }
                />
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
