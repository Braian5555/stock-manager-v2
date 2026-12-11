/**
 * Instalar la app en el celular o la computadora (sin Play Store).
 * Chrome/Edge avisan con "beforeinstallprompt" que la app se puede instalar; se guarda ese aviso
 * apenas arranca la app (antes de que React esté listo) para poder ofrecer un botón "Instalar app".
 * En iPhone no existe ese aviso: se explica cómo hacerlo desde "Compartir".
 */
import { useSyncExternalStore } from 'react';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

export const isIos = (ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') => /iphone|ipad|ipod/i.test(ua);

/** Se llama una vez al arrancar (main.tsx). */
export function captureInstallPrompt(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

export interface InstallState {
  /** Chrome/Edge ofrecen instalar: alcanza con tocar el botón. */
  canPrompt: boolean;
  /** iPhone/iPad en Safari, sin instalar: hay que hacerlo a mano desde "Compartir". */
  iosManual: boolean;
  installed: boolean;
}

let snap: InstallState = { canPrompt: false, iosManual: false, installed: false };
function snapshot(): InstallState {
  const inst = installed || isStandalone();
  const next = { canPrompt: !!deferred && !inst, iosManual: !inst && isIos(), installed: inst };
  if (next.canPrompt !== snap.canPrompt || next.iosManual !== snap.iosManual || next.installed !== snap.installed) snap = next;
  return snap;
}

export function useInstall(): InstallState {
  return useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), snapshot, () => snap);
}

/** Abre el cartel de instalación del navegador. Devuelve true si la persona aceptó. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  if (outcome === 'accepted') installed = true;
  emit();
  return outcome === 'accepted';
}
