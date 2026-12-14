import { FolderDown, FolderOpen, HardDrive, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '../components/ui';
import { StockResetSection } from '../components/StockResetSection';
import { WipeDataSection } from '../components/WipeDataSection';
import { downloadBlob } from '../exports/download';
import {
  backupZip, pickerCancelled, planFolderRestore, saveBackupToFolder, supportsFolderPicker, type FolderBackupResult,
} from '../services/folderBackupService';
import { useFeedback } from '../store/feedback';
import { useSession } from '../store/session';
import { fmtNumber } from '../utils/format';

/**
 * Respaldo: 1) guardar todo en una carpeta (pen drive o de la compu) y volver a cargarlo;
 * 2) restablecer la app de cero, que sólo se habilita después de guardar una copia.
 */
export function BackupPage() {
  const { can, cloudMode, isOwner } = useSession();
  const { confirm, notify } = useFeedback();
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState<FolderBackupResult | null>(null);
  const folders = supportsFolderPicker();
  const includeUsers = can('admin');

  const save = async () => {
    setBusy('Empezando…');
    try {
      if (folders) setSaved(await saveBackupToFolder({ includeUsers, progress: setBusy }));
      else {
        const z = await backupZip({ includeUsers, progress: setBusy });
        downloadBlob(z.blob, z.name);
        setSaved(z.result);
      }
    } catch (e) {
      if (!pickerCancelled(e)) notify(e instanceof Error ? e.message : 'No se pudo guardar el respaldo.', { tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const restore = async () => {
    let plan;
    try {
      plan = await planFolderRestore();
    } catch (e) {
      if (!pickerCancelled(e)) notify(e instanceof Error ? e.message : 'No se pudo leer la carpeta.', { tone: 'error' });
      return;
    }
    const c = plan.counts;
    const ok = await confirm({
      title: 'Cargar un respaldo',
      danger: true,
      confirmLabel: 'Reemplazar los datos',
      message: (
        <div className="stack-sm">
          <p className="alert alert-warn"><b>Los datos de este dispositivo se reemplazan por los del respaldo.</b></p>
          <p>
            Carpeta <b>{plan.folder}</b>, guardada el {new Date(plan.backup.exportedAt).toLocaleString('es-AR')}: {fmtNumber(c.products ?? 0)} productos,{' '}
            {fmtNumber(c.movements ?? 0)} movimientos, {fmtNumber(c.transfers ?? 0)} remitos, {fmtNumber(c.invoices ?? 0)} facturas y {fmtNumber(plan.photos)} fotos.
          </p>
          {cloudMode && <p className="small">Este dispositivo está conectado a la nube: para cargar un respaldo primero desvinculalo en <b>Cuenta y nube</b>, así no se pisan los datos de los demás.</p>}
        </div>
      ),
    });
    if (!ok) return;
    setBusy('Cargando el respaldo…');
    try {
      const r = await plan.run();
      notify(`Respaldo cargado (${fmtNumber(r.photos)} fotos de facturas).`);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo cargar el respaldo.', { tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  // Segunda barrera (además del menú y la ruta): sólo el dueño de la cuenta.
  if (!isOwner) {
    return (
      <>
        <PageHeader title="Respaldo" />
        <p className="card card-pad muted">Este apartado es sólo para el dueño de la cuenta.</p>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Respaldo" />
      <div className="stack">
        <section className="card card-pad stack" aria-labelledby="guardar">
          <h2 id="guardar" className="row"><FolderDown size={18} aria-hidden /> Guardar todo en una carpeta</h2>
          <p className="small muted">
            Guarda toda la información en una carpeta de esta computadora o en un pen drive: los datos completos para volver a cargarlos,
            una planilla por tema (stock del depósito y de cada punto, productos, movimientos, remitos, facturas, conteos, proveedores)
            y las fotos de las facturas. Adentro queda un archivo LEEME que explica qué es cada cosa.
          </p>
          {!folders && <p className="small">Este navegador no deja elegir carpetas: se descarga todo junto en un .zip. Para elegir la carpeta o el pen drive, usá Chrome o Edge en la computadora.</p>}
          {!includeUsers && <p className="small muted">Los usuarios sólo se guardan si quien hace el respaldo es administrador.</p>}
          <div>
            <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void save()}>
              <HardDrive size={18} aria-hidden /> {folders ? 'Elegir carpeta y guardar' : 'Descargar respaldo (.zip)'}
            </button>
          </div>
          {busy && <p className="small" role="status">{busy}</p>}
          {saved && (
            <p className="alert alert-ok small" role="status">
              Guardado en <b>{saved.folder}</b>: {fmtNumber(saved.files)} archivos, {fmtNumber(saved.photos)} fotos de facturas.
              {saved.missingPhotos > 0 && ` ${fmtNumber(saved.missingPhotos)} fotos no se pudieron traer (revisá la conexión a Internet y volvé a guardar).`}
            </p>
          )}
        </section>

        {folders && (
          <section className="card card-pad stack" aria-labelledby="cargar">
            <h2 id="cargar" className="row"><FolderOpen size={18} aria-hidden /> Cargar un respaldo</h2>
            <p className="small muted">Elegí la carpeta "Respaldo_…" que guardó la app. Reemplaza los datos de este dispositivo por los del respaldo, con las fotos de las facturas.</p>
            <div><button type="button" className="btn" disabled={!!busy} onClick={() => void restore()}><FolderOpen size={18} aria-hidden /> Elegir carpeta y cargar</button></div>
          </section>
        )}

        <section className="stack" aria-labelledby="cero">
          <h2 id="cero" className="row"><RotateCcw size={18} aria-hidden /> Restablecer de cero</h2>
          {saved ? (
            <p className="small muted">Ya guardaste una copia en {saved.folder}. Las dos opciones piden tu PIN.{cloudMode && ' Como la app está en la nube, se borra en todos los dispositivos, no sólo en este.'}</p>
          ) : (
            <p className="alert alert-warn small">Para restablecer, primero guardá todo en una carpeta (arriba). Así siempre queda una copia de lo que se borra.</p>
          )}
          <fieldset disabled={!saved || !!busy} className="stack" style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: saved ? 1 : 0.55 }}>
            <StockResetSection />
            <WipeDataSection />
          </fieldset>
        </section>
      </div>
    </>
  );
}
