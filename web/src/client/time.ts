/** Preserve machine-readable UTC timestamps while displaying the reader's local time. */
export function localizeTimes(root: ParentNode): void {
  const format = new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  for (const time of root.querySelectorAll<HTMLTimeElement>('time[datetime]')) {
    const date = new Date(time.dateTime);
    if (!Number.isFinite(date.getTime())) continue;
    time.textContent = format.format(date);
    time.title = `${format.format(date)} (${format.resolvedOptions().timeZone})`;
  }
}
