import { startTransition } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Pagination,
  PaginationContent,
  PaginationNavigation,
  PaginationNext,
  PaginationPageJump,
  PaginationPageList,
  PaginationPageSize,
  PaginationPrevious,
} from '@/app/components/base/pagination'
import { APP_PAGE_LIMIT } from '@/config'

const pageSizeOptions = [APP_PAGE_LIMIT, ...[25, 50].filter((size) => size > APP_PAGE_LIMIT)]

type LogPaginationProps = {
  page: number
  limit: number
  total?: number
  /** The total is a lower bound, so more pages can exist than it implies. */
  totalCapped?: boolean
  isPlaceholderData: boolean
  onPageChange: (page: number) => void
  onLimitChange: (limit: number) => void
}

export function LogPagination({
  page,
  limit,
  total = 0,
  totalCapped = false,
  isPlaceholderData,
  onPageChange,
  onLimitChange,
}: LogPaginationProps) {
  const { t } = useTranslation(['common'])

  // Keep the size selector available when a larger page size fits all results.
  if (total <= APP_PAGE_LIMIT) return null

  const totalPages = Math.ceil(total / limit)

  return (
    <Pagination
      page={page}
      totalPages={totalPages}
      aria-busy={isPlaceholderData || undefined}
      aria-disabled={isPlaceholderData || undefined}
      onPageChange={(nextPage) => {
        if (!isPlaceholderData) startTransition(() => onPageChange(nextPage))
      }}
      className="min-h-14 shrink-0 px-0 aria-busy:opacity-60"
    >
      <PaginationContent>
        <PaginationNavigation>
          <PaginationPrevious />
          <PaginationPageJump
            disabled={isPlaceholderData}
            focusableWhenDisabled
            aria-label={
              totalCapped
                ? t(($) => $['pagination.editPageNumber'], { page, totalPages: `${totalPages}+` })
                : undefined
            }
          >
            {totalCapped ? `${page}/${totalPages}+` : undefined}
          </PaginationPageJump>
          <PaginationNext />
        </PaginationNavigation>
        <PaginationPageList className="@max-2xl:hidden" />
        <PaginationPageSize
          value={limit}
          options={pageSizeOptions}
          onValueChange={(nextLimit) => {
            if (isPlaceholderData) return
            startTransition(() => {
              onPageChange(1)
              onLimitChange(nextLimit)
            })
          }}
        />
      </PaginationContent>
    </Pagination>
  )
}
