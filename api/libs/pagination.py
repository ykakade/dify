from __future__ import annotations

import math
from dataclasses import dataclass

from sqlalchemy import Select, func, select
from sqlalchemy.orm import InstrumentedAttribute, Session


@dataclass
class PaginatedResult[T]:
    """Minimal pagination container backed by plain SQLAlchemy queries.

    Drop-in replacement for Flask-SQLAlchemy's ``db.paginate`` return value.
    Only the attributes actually consumed across the codebase are exposed:
    ``items``, ``total``, ``page``, ``per_page``, ``pages``, ``has_next``.

    ``total`` is exact unless ``total_capped`` is true. A capped total is a lower
    bound that still covers every returned row and the next page, if there is one,
    so ``pages`` and ``has_next`` stay valid for navigation in both cases.
    """

    items: list[T]
    total: int
    page: int
    per_page: int
    total_capped: bool = False

    @property
    def pages(self) -> int:
        if self.total == 0 or self.per_page == 0:
            return 0
        return math.ceil(self.total / self.per_page)

    @property
    def has_next(self) -> bool:
        return self.page < self.pages

    def __iter__(self):
        return iter(self.items)


def clamp_pagination(page: int, per_page: int, max_per_page: int | None = None) -> tuple[int, int]:
    """Return the ``(page, per_page)`` a paginated query will actually use.

    Callers that report ``has_more`` next to a page of rows have to derive it
    from the same numbers the query ran with. Computing it from the requested
    values instead lets a request for ``limit=0`` be served one row while the
    response claims a page size of zero, which makes ``page * limit < total``
    true for every page and gives the client a pager that never ends.
    """
    if max_per_page is not None:
        per_page = min(per_page, max_per_page)
    return max(1, page), max(1, per_page)


def paginate_query(
    stmt: Select,
    *,
    session: Session,
    page: int = 1,
    per_page: int = 20,
    max_per_page: int | None = None,
) -> PaginatedResult:
    """Execute *stmt* as a paginated query using plain SQLAlchemy.

    Parameters
    ----------
    stmt:
        A SQLAlchemy ``select()`` statement.
    page:
        1-based page number.
    per_page:
        Number of items per page.
    max_per_page:
        Hard ceiling for *per_page*; ``None`` means no cap.
    session:
        SQLAlchemy session used to execute the count and page queries.
    """
    page, per_page = clamp_pagination(page, per_page, max_per_page)

    # total count — wrap in a scalar subquery so arbitrary selects work.
    # Strip ORDER BY only: it cannot change the count, but a retained ORDER BY
    # forces PostgreSQL to sort the entire match set inside the COUNT(*)
    # subquery, saturating read IOPS on large tables (#45734). LIMIT/OFFSET
    # on the input statement are preserved so a pre-limited statement counts
    # the correct window, not the full table.
    count_base = stmt.order_by(None)
    count_stmt = select(func.count()).select_from(count_base.subquery())
    total: int = session.scalar(count_stmt) or 0  # type: ignore[assignment]

    # fetch the page
    offset = (page - 1) * per_page
    page_stmt = stmt.limit(per_page).offset(offset)
    items = list(session.scalars(page_stmt).all())

    return PaginatedResult(
        items=items,
        total=total,
        page=page,
        per_page=per_page,
    )


def paginate_query_with_capped_total[T, IdT](
    stmt: Select[tuple[T]],
    *,
    session: Session,
    id_column: InstrumentedAttribute[IdT],
    total_cap: int,
    page: int,
    per_page: int,
) -> PaginatedResult[T]:
    """Paginate *stmt* without counting more than ``total_cap + 1`` matching rows.

    Use this for histories that grow without limit, where an exact total makes a
    one-row page read every matching row (#45734).

    Preconditions: *stmt* selects one entity, has no DISTINCT, LIMIT or OFFSET, and
    is ordered by a column that an index can return in order for its main filters.
    *id_column* is a column of that entity, and *total_cap* is positive.

    Postconditions: the items are the same as those from ``paginate_query``. The
    total is exact up to *total_cap*, and also on the last page beyond it. Otherwise
    ``total_capped`` is true and the total is a lower bound, as ``PaginatedResult``
    describes. The function only reads, and database errors propagate.
    """
    page, per_page = clamp_pagination(page, per_page)

    # Unlike the exact count above, keep ORDER BY here. The database can stop at the
    # cap when it walks the ordering index. Without the order, PostgreSQL can choose a
    # sequential scan and read other owners' rows until it finds enough matches.
    counted = stmt.with_only_columns(id_column, maintain_column_froms=True).limit(total_cap + 1).subquery()
    total = session.scalar(select(func.count()).select_from(counted)) or 0
    exceeds_cap = total > total_cap

    # Beyond the cap the count cannot tell whether a next page exists, so read one more row.
    offset = (page - 1) * per_page
    rows = list(session.scalars(stmt.limit(per_page + 1 if exceeds_cap else per_page).offset(offset)).all())
    reached_end = 0 < len(rows) <= per_page
    if exceeds_cap:
        rows_seen = offset + len(rows) if rows else 0
        total = rows_seen if reached_end else max(total_cap, rows_seen)

    return PaginatedResult(
        items=rows[:per_page],
        total=total,
        page=page,
        per_page=per_page,
        total_capped=exceeds_cap and not reached_end,
    )
