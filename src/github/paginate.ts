/** PAGE is how many items one GraphQL page asks for: GitHub's maximum. */
export const PAGE = 100;

/** Page is one GraphQL connection page: its items and its pageInfo. */
export interface Page {
  items: unknown;
  pageInfo: unknown;
}

/** paginate reads pages until `limit` items or the last page. */
export async function paginate(
  limit: number,
  read: (first: number, after?: string) => Promise<Page>,
): Promise<unknown[]> {
  const items: unknown[] = [];
  let after: string | undefined;
  while (items.length < limit) {
    const page = await read(Math.min(PAGE, limit - items.length), after);
    const list = (page.items as { nodes?: unknown })?.nodes;
    if (Array.isArray(list)) items.push(...list);
    const info = page.pageInfo as { hasNextPage?: unknown; endCursor?: unknown } | undefined;
    if (info?.hasNextPage !== true || typeof info.endCursor !== "string") break;
    after = info.endCursor;
  }
  return items;
}
