import { useEffect, useId } from 'react';

/**
 * Pantallas con algo cargado y todavía sin guardar (un remito a medio armar, por ejemplo).
 * Mientras haya alguna, la app no se recarga sola para instalar una versión nueva.
 */
const dirty = new Set<string>();

export const hasUnsavedWork = () => dirty.size > 0;

export function setUnsavedWork(key: string, on: boolean) {
  if (on) dirty.add(key);
  else dirty.delete(key);
}

/** Marca la pantalla como "con cambios sin guardar" mientras `on` sea verdadero. */
export function useUnsavedWork(on: boolean) {
  const key = useId();
  useEffect(() => {
    setUnsavedWork(key, on);
    return () => setUnsavedWork(key, false);
  }, [key, on]);
}
