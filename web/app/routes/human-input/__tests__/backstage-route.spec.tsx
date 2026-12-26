import type { RouteObject } from 'react-router'
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, matchRoutes, RouterProvider } from 'react-router'
import { humanInputRoutes } from '../../human-input.routes'

const mocks = vi.hoisted(() => ({
  backstageForm: vi.fn(),
  consoleForm: vi.fn(),
  gate: { enabled: false },
}))

vi.mock('@/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config')>()),
  get ENABLE_HITL_IM() {
    return mocks.gate.enabled
  },
}))
vi.mock('../human-input-layout', async () => {
  const { Outlet } = await import('react-router')
  return { Component: () => <Outlet /> }
})
vi.mock('@/features/human-input/console/backstage-form', () => ({
  default: ({ formToken }: { formToken: string }) => {
    mocks.backstageForm(formToken)
    return <div>Backstage form {formToken}</div>
  },
}))
vi.mock('@/features/human-input/console/form', () => ({
  default: ({ formToken }: { formToken: string }) => {
    mocks.consoleForm(formToken)
    return <div>Console form {formToken}</div>
  },
}))

// React Router clears resolved `lazy` fields in place, so each page load needs its own routes.
const createRoutes = () => {
  const copyLazy = (route: RouteObject) =>
    typeof route.lazy === 'object' ? { lazy: { ...route.lazy } } : {}
  return [
    {
      ...humanInputRoutes,
      ...copyLazy(humanInputRoutes),
      children: humanInputRoutes.children?.map((route) => ({ ...route, ...copyLazy(route) })),
    } as RouteObject,
  ]
}

const openURL = (url: string) =>
  render(<RouterProvider router={createMemoryRouter(createRoutes(), { initialEntries: [url] })} />)

describe('Backstage form route', () => {
  beforeEach(() => {
    mocks.gate.enabled = false
    mocks.backstageForm.mockReset()
    mocks.consoleForm.mockReset()
  })

  it.each([
    [
      '/human-input/backstage/token-1',
      'human-input/backstage/:formToken',
      { formToken: 'token-1' },
    ],
    ['/human-input/token-1', 'human-input/:formToken', { formToken: 'token-1' }],
    ['/form/token-1', 'form/:token', { token: 'token-1' }],
  ])('identifies the page for %s by its URL alone', (url, path, params) => {
    const match = matchRoutes([humanInputRoutes], url)?.at(-1)

    expect(match?.route.path).toBe(path)
    expect(match?.params).toEqual(params)
  })

  it.each([false, true])(
    'opens the Backstage form directly when the V2 release gate is %s',
    async (enabled) => {
      mocks.gate.enabled = enabled
      openURL('/human-input/backstage/approval%2Btoken')

      expect(await screen.findByText('Backstage form approval+token')).toBeInTheDocument()
      expect(mocks.backstageForm).toHaveBeenCalledWith('approval+token')
      expect(mocks.consoleForm).not.toHaveBeenCalled()
    },
  )

  it('opens the same page again after a refresh', async () => {
    const { unmount } = openURL('/human-input/backstage/token-1')
    expect(await screen.findByText('Backstage form token-1')).toBeInTheDocument()
    unmount()

    openURL('/human-input/backstage/token-1')
    expect(await screen.findByText('Backstage form token-1')).toBeInTheDocument()
    expect(mocks.consoleForm).not.toHaveBeenCalled()
  })
})
