import { describe, expect, it } from 'vitest';
import { hasUnsavedWork, setUnsavedWork } from '../../src/utils/unsaved';

describe('trabajo sin guardar', () => {
  it('mientras una pantalla tiene algo cargado, la app no está libre para actualizarse', () => {
    expect(hasUnsavedWork()).toBe(false);
    setUnsavedWork('remito', true);
    setUnsavedWork('conteo', true);
    expect(hasUnsavedWork()).toBe(true);
    setUnsavedWork('remito', false);
    expect(hasUnsavedWork()).toBe(true);
    setUnsavedWork('conteo', false);
    expect(hasUnsavedWork()).toBe(false);
  });
});
