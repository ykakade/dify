import { page } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'
import { LogPagination } from '../log-pagination'

describe('LogPagination', () => {
  it('marks a capped total as a lower bound and still opens the last known page', async () => {
    // Narrow containers hide the page list.
    await page.viewport(1024, 600)
    const onPageChange = vi.fn<(nextPage: number) => void>()
    const props = {
      page: 2,
      limit: 25,
      total: 10_000,
      isPlaceholderData: false,
      onPageChange,
      onLimitChange: vi.fn<(limit: number) => void>(),
    }
    const screen = await render(<LogPagination {...props} totalCapped />)

    await expect.element(page.getByText('2/400+', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Go to page 400' }).click()
    expect(onPageChange).toHaveBeenCalledWith(400)

    await screen.rerender(<LogPagination {...props} totalCapped={false} />)
    await expect.element(page.getByText('400+')).not.toBeInTheDocument()
  })
})
