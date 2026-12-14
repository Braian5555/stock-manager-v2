import { describe, expect, it } from 'vitest';
import { MODULE_PERMISSIONS, visibleModules } from '../../src/layouts/modules';
import { PERMISSIONS, type Access } from '../../src/models';
import { normalizeSettings } from '../../src/services/settingsService';

describe('Respaldo: sólo el dueño de la cuenta', () => {
  const settings = normalizeSettings({});
  const admin = new Set<Access>(PERMISSIONS);
  const owner = new Set<Access>([...PERMISSIONS, 'owner']);

  it('pide el acceso "owner", que no es un permiso asignable', () => {
    expect(MODULE_PERMISSIONS.backup).toEqual(['owner']);
    expect((PERMISSIONS as readonly string[]).includes('owner')).toBe(false);
  });

  it('un administrador con todos los permisos no lo ve; el dueño sí', () => {
    expect(visibleModules(settings, (ps) => ps.some((p) => admin.has(p)))).not.toContain('backup');
    expect(visibleModules(settings, (ps) => ps.some((p) => owner.has(p)))).toContain('backup');
  });
});
