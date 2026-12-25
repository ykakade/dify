import type { CommonNodeType } from '@/app/components/workflow/types'
import { act } from '@testing-library/react'
import { useStoreApi } from 'reactflow'
import { createNode } from '@/app/components/workflow/__tests__/fixtures'
import { renderWorkflowCanvasHook } from '@/app/components/workflow/__tests__/workflow-test-env'
import { useNodeDataUpdate } from '@/app/components/workflow/hooks/use-node-data-update'
import { BlockEnum, NodeRunningStatus } from '@/app/components/workflow/types'
import useNodeCrud from '../use-node-crud'

type TestNodeData = CommonNodeType<{ value: string; optional?: string }>
const createData = (value = 'initial'): TestNodeData => ({
  type: BlockEnum.LLM,
  title: 'Test Node',
  desc: '',
  value,
})

it('saves edits to the current node after switching the editor to another node', () => {
  const { result, rerender } = renderWorkflowCanvasHook(
    ({ id, data }) => ({
      ...useNodeCrud(id, data),
      flow: useStoreApi(),
    }),
    {
      initialProps: { id: 'node-1', data: createData() },
      nodes: [
        createNode({ id: 'node-1', data: createData() }),
        createNode({ id: 'node-2', data: createData() }),
      ],
    },
  )

  act(() => result.current.setInputs(createData('changed')))
  expect(
    result.current.flow
      .getState()
      .getNodes()
      .map((node) => [node.id, node.data.value]),
  ).toEqual([
    ['node-1', 'changed'],
    ['node-2', 'initial'],
  ])

  rerender({ id: 'node-2', data: createData() })
  act(() => result.current.setInputs(createData('latest')))
  expect(
    result.current.flow
      .getState()
      .getNodes()
      .map((node) => [node.id, node.data.value]),
  ).toEqual([
    ['node-1', 'changed'],
    ['node-2', 'latest'],
  ])
})

const setupNode = (data: TestNodeData) => {
  const { result } = renderWorkflowCanvasHook(
    () => ({
      ...useNodeCrud('node-1', data),
      ...useNodeDataUpdate(),
      flow: useStoreApi(),
    }),
    { nodes: [createNode({ id: 'node-1', data })] },
  )
  return { result, getData: () => result.current.flow.getState().getNodes()[0]!.data }
}

it('removes a field that the saved configuration no longer has', () => {
  const { result, getData } = setupNode({ ...createData(), optional: 'configured' })
  expect(getData()).toHaveProperty('optional', 'configured')

  act(() => result.current.setInputs(createData('changed')))

  expect(getData()).not.toHaveProperty('optional')
  expect(getData()).toMatchObject({ title: 'Test Node', value: 'changed' })
})

it('keeps a field that another editor added after the configuration was rendered', () => {
  const { result, getData } = setupNode(createData())

  act(() => {
    result.current.handleNodeDataUpdate({
      id: 'node-1',
      data: { retry_config: { retry_enabled: true, max_retries: 3, retry_interval: 100 } },
    })
    result.current.setInputs(createData('changed'))
  })

  expect(getData()).toMatchObject({
    value: 'changed',
    retry_config: { retry_enabled: true, max_retries: 3, retry_interval: 100 },
  })
})

it('keeps selection and run state when a stale configuration is saved', () => {
  const { result, getData } = setupNode({
    ...createData(),
    selected: true,
    _singleRunningStatus: NodeRunningStatus.Running,
  })

  act(() => result.current.setInputs(createData('changed')))

  expect(getData()).toMatchObject({
    value: 'changed',
    selected: true,
    _singleRunningStatus: NodeRunningStatus.Running,
  })
})
