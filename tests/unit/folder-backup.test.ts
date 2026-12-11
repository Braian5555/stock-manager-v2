import { describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { ensureBaseData, loadDemoData } from '../../src/services/seedService';
import { BACKUP_JSON, PHOTOS_DIR, PHOTOS_INDEX, buildFolderBackup, type PhotoIndexEntry } from '../../src/services/folderBackupService';
import { validateBackup } from '../../src/services/backupService';

describe('respaldo en carpeta', () => {
  it('arma LEEME, el respaldo completo, una planilla por tema y las fotos de facturas', async () => {
    await ensureBaseData();
    await loadDemoData();
    const now = new Date().toISOString();
    await db.invoices.put({ id: 'f1', date: '2026-12-10', number: 'A 0001-00000001', pages: [{ id: 'p1', width: 10, height: 10, bytes: 3 }], createdAt: now, updatedAt: now } as never);
    await db.invoiceImages.put({ id: 'p1', invoiceId: 'f1', type: 'image/jpeg', data: btoa('abc'), uploaded: 1 });

    const r = await buildFolderBackup({ includeUsers: true });
    const paths = r.entries.map((e) => e.path);
    expect(paths[0]).toBe('LEEME.txt');
    expect(paths).toContain(BACKUP_JSON);
    for (const t of ['Stock', 'Productos', 'Movimientos', 'Remitos', 'Facturas', 'Stock_de_cada_punto'])
      expect(paths).toContain(`planillas/${t}.xlsx`);

    const json = JSON.parse(r.entries.find((e) => e.path === BACKUP_JSON)!.data as string);
    expect(validateBackup(json).ok).toBe(true);
    expect(Array.isArray(json.tables.users)).toBe(true);

    expect(r.photos).toBe(1);
    const photo = r.entries.find((e) => e.path.startsWith(`${PHOTOS_DIR}/`) && e.path.endsWith('.jpg'))!;
    expect(new TextDecoder().decode(photo.data as Uint8Array)).toBe('abc');
    const index = JSON.parse(r.entries.find((e) => e.path === `${PHOTOS_DIR}/${PHOTOS_INDEX}`)!.data as string) as PhotoIndexEntry[];
    expect(index[0]).toMatchObject({ pageId: 'p1', invoiceId: 'f1', type: 'image/jpeg' });
    expect(`${PHOTOS_DIR}/${index[0].file}`).toBe(photo.path);
  });

  it('sin permiso de administrador no guarda usuarios', async () => {
    await ensureBaseData();
    const r = await buildFolderBackup({ includeUsers: false });
    const json = JSON.parse(r.entries.find((e) => e.path === BACKUP_JSON)!.data as string);
    expect(json.tables.users).toBeUndefined();
  });
});
