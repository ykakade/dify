import type { KnowledgeRetrievalNodeType } from '../types'
import type { ValueSelector } from '@/app/components/workflow/types'
import { produce } from 'immer'
import { useCallback, useEffect, useRef } from 'react'

type Params = {
  inputs: KnowledgeRetrievalNodeType
  doSetInputs: (inputs: KnowledgeRetrievalNodeType) => void
}

const useKnowledgeInputManager = ({ inputs, doSetInputs }: Params) => {
  const inputRef = useRef(inputs)

  useEffect(() => {
    inputRef.current = inputs
  }, [inputs])

  const setInputs = useCallback(
    (nextInputs: KnowledgeRetrievalNodeType) => {
      // Keep the settings of the inactive retrieval mode: legacy single-retrieval nodes reuse their
      // saved limits when they move to multi-way retrieval.
      doSetInputs(nextInputs)
      inputRef.current = nextInputs
    },
    [doSetInputs],
  )

  const handleQueryVarChange = useCallback(
    (newVar: ValueSelector | string) => {
      const nextInputs = produce(inputRef.current, (draft) => {
        draft.query_variable_selector = newVar as ValueSelector
      })
      setInputs(nextInputs)
    },
    [setInputs],
  )

  const handleQueryAttachmentChange = useCallback(
    (newVar: ValueSelector | string) => {
      const nextInputs = produce(inputRef.current, (draft) => {
        draft.query_attachment_selector = newVar as ValueSelector
      })
      setInputs(nextInputs)
    },
    [setInputs],
  )

  return {
    inputRef,
    setInputs,
    handleQueryVarChange,
    handleQueryAttachmentChange,
  }
}

export default useKnowledgeInputManager
