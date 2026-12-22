export function historyPage<T>(records: T[], requested: number, size: number) {
  const last = Math.max(0, Math.ceil(records.length / size) - 1);
  const index = Math.min(requested, last);
  return { index, last, items: records.slice(index * size, (index + 1) * size) };
}

export function HistoryPager({ page, change }: {
  page: { index: number; last: number }; change: (index: number) => void;
}) {
  if (!page.last) return null;
  return <div className="actions">
    <button disabled={!page.index} onClick={() => change(page.index - 1)}>Previous</button>
    <span aria-live="polite">Page {page.index + 1} of {page.last + 1}</span>
    <button disabled={page.index === page.last} onClick={() => change(page.index + 1)}>Next</button>
  </div>;
}
