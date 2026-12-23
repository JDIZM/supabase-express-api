/**
 * One page of a list, with the reply's `pagination` object. The total is counted apart from the
 * page, so a page past the end still reports the real total.
 */
export async function paginate<Row>(
  { page, limit }: { page: number; limit: number },
  selectRows: (limit: number, offset: number) => PromiseLike<Row[]>,
  countRows: PromiseLike<number>
) {
  const rows = await selectRows(limit, (page - 1) * limit)
  const total = await countRows

  return { rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } }
}
