import type { SyncDraftCallback } from '@/app/components/workflow/hooks-store/store'
import { produce } from 'immer'
import { useCallback } from 'react'
import { useCollaborativeWorkflow } from './use-collaborative-workflow'
import { useNodesSyncDraft } from './use-nodes-sync-draft'
import { useNodesReadOnly } from './use-workflow'

type NodeDataUpdatePayload = {
  id: string
  data: Record<string, unknown>
  /** Top-level data keys to delete. `data` is merged, so omitting a key from it keeps the old value. */
  removedKeys?: readonly string[]
}

export const useNodeDataUpdate = () => {
  const { handleSyncWorkflowDraft } = useNodesSyncDraft()
  const { getNodesReadOnly } = useNodesReadOnly()
  const collaborativeWorkflow = useCollaborativeWorkflow()

  const handleNodeDataUpdate = useCallback(
    ({ id, data, removedKeys = [] }: NodeDataUpdatePayload) => {
      const { nodes, setNodes } = collaborativeWorkflow.getState()
      const newNodes = produce(nodes, (draft) => {
        const currentNode = draft.find((node) => node.id === id)!

        if (!currentNode) return

        const nextData: typeof currentNode.data = { ...currentNode.data, ...data }
        removedKeys.forEach((key) => Reflect.deleteProperty(nextData, key))
        currentNode.data = nextData
      })
      setNodes(newNodes)
    },
    [collaborativeWorkflow],
  )

  const handleNodeDataUpdateWithSyncDraft = useCallback(
    (
      payload: NodeDataUpdatePayload,
      options?: {
        sync?: boolean
        notRefreshWhenSyncError?: boolean
        callback?: SyncDraftCallback
      },
    ) => {
      if (getNodesReadOnly()) return

      handleNodeDataUpdate(payload)
      void handleSyncWorkflowDraft(
        options?.sync,
        options?.notRefreshWhenSyncError,
        options?.callback,
      )
    },
    [handleSyncWorkflowDraft, handleNodeDataUpdate, getNodesReadOnly],
  )

  return {
    handleNodeDataUpdate,
    handleNodeDataUpdateWithSyncDraft,
  }
}
