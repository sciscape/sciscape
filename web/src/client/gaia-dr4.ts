/** Live countdown to the Gaia DR4 release; the server renders the starting values. */
export function startCountdown(root: Document = document, now: () => number = Date.now): () => void {
  const box = root.querySelector<HTMLElement>('[data-dr4-countdown]');
  const release = Date.parse(box?.dataset.dr4Countdown ?? '');
  if (!box || !Number.isFinite(release)) return () => {};
  const parts = ['days', 'hours', 'minutes', 'seconds'].map((unit) => box.querySelector<HTMLElement>(`[data-unit="${unit}"]`));
  const tick = () => {
    const left = Math.max(0, Math.floor((release - now()) / 1000));
    const values = [Math.floor(left / 86_400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60];
    parts.forEach((part, i) => {
      if (part) part.textContent = String(values[i]).padStart(2, '0');
    });
    if (left === 0) {
      box.classList.add('dr4-countdown-done');
      clearInterval(timer);
    }
  };
  const timer = setInterval(tick, 1000);
  tick();
  return () => clearInterval(timer);
}

startCountdown();
