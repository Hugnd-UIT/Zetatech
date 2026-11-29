export function setVisibleInterval(callback: () => unknown | Promise<unknown>, delay: number): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = () => {
    clear();
    if (!stopped && visible()) timer = setTimeout(() => void run(), delay);
  };

  const run = async () => {
    clear();
    if (stopped || running || !visible()) return;

    running = true;
    try {
      await callback();
    } catch {} finally {
      running = false;
      schedule();
    }
  };

  const handle = () => {
    clear();
    if (visible()) void run();
  };

  if (typeof document !== "undefined") document.addEventListener("visibilitychange", handle);
  schedule();

  return () => {
    stopped = true;
    clear();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handle);
  };
}
