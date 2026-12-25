import type { CommonNodeType } from '@/app/components/workflow/types'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useNodeDataUpdate } from '../../../hooks/use-node-data-update'

// Selection and `_`-prefixed run state are written by the canvas and single runs, not by node
// configuration, so a configuration snapshot that lacks them must not clear them.
const isConfigKey = (key: string) => key !== 'selected' && !key.startsWith('_')

const useNodeCrud = <T>(id: string, data: CommonNodeType<T>) => {
  const { handleNodeDataUpdateWithSyncDraft } = useNodeDataUpdate()
  const updateRef = useRef(handleNodeDataUpdateWithSyncDraft)
  const dataRef = useRef(data)

  useEffect(() => {
    updateRef.current = handleNodeDataUpdateWithSyncDraft
  }, [handleNodeDataUpdateWithSyncDraft])

  useLayoutEffect(() => {
    dataRef.current = data
  }, [data])

  /**
   * Saves a full configuration snapshot. A configuration key that the rendered node has and the
   * snapshot lacks was deleted by the caller, so it is removed from the node. Keys that reached the
   * canvas after the last render are unknown to the caller and are kept.
   */
  const setInputs = useCallback(
    (newInputs: CommonNodeType<T>) => {
      updateRef.current({
        id,
        data: newInputs,
        removedKeys: Object.keys(dataRef.current).filter(
          (key) => isConfigKey(key) && !Object.hasOwn(newInputs, key),
        ),
      })
    },
    [id],
  )

  return {
    inputs: data,
    setInputs,
  }
}

export default useNodeCrud
