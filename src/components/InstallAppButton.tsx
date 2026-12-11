import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import { promptInstall, useInstall } from '../services/installService';
import { Modal } from './ui/Modal';

/** Botón "Instalar app" en la barra de arriba: sólo aparece si se puede instalar y todavía no está instalada. */
export function InstallAppButton() {
  const { canPrompt, iosManual } = useInstall();
  const [help, setHelp] = useState(false);
  if (!canPrompt && !iosManual) return null;
  return (
    <>
      <button type="button" className="btn btn-sm install-trigger" onClick={() => (canPrompt ? void promptInstall() : setHelp(true))} title="Instalar la app en este dispositivo">
        <Smartphone size={16} aria-hidden /> <span>Instalar app</span>
      </button>
      <Modal open={help} title="Instalar en el iPhone" onClose={() => setHelp(false)}
        footer={<button type="button" className="btn" onClick={() => setHelp(false)}>Listo</button>}>
        <ol className="stack-sm" style={{ paddingLeft: 18, margin: 0 }}>
          <li>Abrí esta página en <b>Safari</b>.</li>
          <li>Tocá el botón <b>Compartir</b> (el cuadrado con la flecha para arriba).</li>
          <li>Elegí <b>Agregar a inicio</b> y después <b>Agregar</b>.</li>
        </ol>
        <p className="small muted">Queda con su ícono en la pantalla de inicio y se abre como una app.</p>
      </Modal>
    </>
  );
}
