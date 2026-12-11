// Verzögertes Speichern außerhalb des Szenen-Editors (Kodex-Einträge, Snippets): vor einem Export erst abschließen,
// sonst fehlt, was gerade noch getippt wurde. (Szenen: saveAllOrThrow in editor/scope.ts)
const flushers = new Set<() => Promise<unknown>>();

/** Meldet eine Speicherfunktion an; gibt die Abmeldung zurück (z. B. als Aufräumfunktion eines Effekts). */
export function registerPendingEdit(flush: () => Promise<unknown>): () => void {
  flushers.add(flush);
  return () => void flushers.delete(flush);
}

/** Alles Ausstehende jetzt speichern. Fehler melden die Editoren selbst. */
export async function flushPendingEdits(): Promise<void> {
  await Promise.all([...flushers].map((f) => f().catch(() => undefined)));
}
