// A cancelled worker can still report its interrupted importScripts download.
// Handle only that late event, never a live failure or a script exception.
function cancelledImport(event: ErrorEvent) {
  if (
    event.error == null &&
    /^(?:(?:Uncaught )?NetworkError: (?:Failed to execute ['"]importScripts['"]|Load failed\b)|Load failed\b)/i.test(
      event.message,
    )
  )
    event.preventDefault();
}

export function terminateWorker(worker?: Worker | null) {
  if (!worker) return;
  worker.onerror = null;
  worker.addEventListener("error", cancelledImport);
  worker.terminate();
}
