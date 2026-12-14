import { BookUser, Snowflake, UtensilsCrossed, CookingPot, ReceiptText, Store, Wallet, BookOpen, Armchair, LineChart,
  ArrowLeftRight, BarChart3, Boxes, ClipboardCheck, Cloud, Download, Forklift, HardDrive, Home, MapPin, Package, Plug, Receipt, Ruler, Scale, Settings as SettingsIcon,
  ShoppingCart, Stethoscope, Tags, Truck, UserCog, ChefHat, CakeSlice, TrendingDown, LayoutDashboard,
  type LucideIcon,
} from 'lucide-react';
import type { Access, ModuleKey, Permission, Settings } from '../models';
import { MODULES, salonOn } from '../services/settingsService';

export const MODULE_PATH: Record<ModuleKey, string> = {
  dashboard: '/',
  stock: '/stock',
  count: '/conteo',
  orders: '/pedidos',
  invoices: '/facturas',
  transfers: '/remitos',
  products: '/productos',
  suppliers: '/proveedores',
  locations: '/ubicaciones',
  categories: '/familias',
  units: '/unidades',
  movements: '/movimientos',
  reconciliation: '/conciliacion',
  reports: '/reportes',
  production: '/produccion',
  pastry: '/pasteleria',
  showcase: '/camara',
  salon: '/salon',
  kitchen: '/cocina',
  fiscal: '/comprobantes',
  salonConfig: '/salon/configuracion',
  diagnostics: '/diagnostico',
  export: '/exportar',
  backup: '/respaldo',
  integrations: '/integraciones',
  cloud: '/nube',
  users: '/usuarios',
  settings: '/configuracion',
};

export const MODULE_ICON: Record<ModuleKey, LucideIcon> = {
  dashboard: Home,
  stock: Boxes,
  count: ClipboardCheck,
  orders: ShoppingCart,
  invoices: Receipt,
  transfers: Forklift,
  products: Package,
  suppliers: Truck,
  locations: MapPin,
  categories: Tags,
  units: Ruler,
  movements: ArrowLeftRight,
  reconciliation: Scale,
  reports: BarChart3,
  production: ChefHat,
  pastry: CakeSlice,
  showcase: Snowflake,
  salon: UtensilsCrossed,
  kitchen: CookingPot,
  fiscal: ReceiptText,
  salonConfig: SettingsIcon,
  diagnostics: Stethoscope,
  export: Download,
  backup: HardDrive,
  integrations: Plug,
  cloud: Cloud,
  users: UserCog,
  settings: SettingsIcon,
};

/** Nombre corto para las barras de navegación (el menú completo usa el nombre largo). */
const SHORT_LABEL: Partial<Record<ModuleKey, string>> = {
  transfers: 'Remitos',
  export: 'Exportar',
  cloud: 'Cuenta',
  reconciliation: 'Conciliación',
};

/**
 * Módulos retirados (pedidos, proveedores, remitos, reportes, conciliación): la app se dedica a
 * stock, panadería (producción) y facturas para el administrativo.
 * Sus datos se conservan (los proveedores siguen en cada producto); sólo dejan de mostrarse.
 * Para reactivarlos alcanza con sacarlos de esta lista.
 */
export const RETIRED_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>(['reports', 'reconciliation']);
export const moduleEnabled = (k: ModuleKey) => !RETIRED_MODULES.has(k);
/** ¿Se muestra el módulo? Además de los retirados, el Salón entero se oculta si no se usa. */
export const moduleOn = (s: Pick<Settings, 'salon'> | undefined, k: ModuleKey) => moduleEnabled(k) && (!SALON_MODULES.has(k) || salonOn(s));
/** ¿Está activada la conexión opcional con Maxirest? Apagada, Maxirest no aparece en la app. */
export const maxirestOn = (s: Pick<Settings, 'maxirest'> | undefined) => s?.maxirest === true;
/** Permisos que sólo servían a los módulos retirados (se ocultan al editar usuarios). */
export const RETIRED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([]);

/** Grupos para "Más" (celular y computadora). */
export const MODULE_GROUPS: { title: string; keys: ModuleKey[] }[] = [
  { title: 'Operación diaria', keys: ['dashboard', 'stock', 'transfers', 'count', 'production', 'pastry', 'showcase', 'movements'] },
  { title: 'Compras', keys: ['invoices', 'orders', 'suppliers'] },
  { title: 'Catálogo', keys: ['products', 'categories', 'units', 'locations'] },
  { title: 'Administración', keys: ['cloud', 'users', 'export', 'backup', 'integrations', 'diagnostics', 'settings'] },
];

/** Permisos que habilitan cada módulo (alcanza con tener uno). */
export const MODULE_PERMISSIONS: Record<ModuleKey, Access[]> = {
  dashboard: ['stock.view'],
  stock: ['stock.view'],
  count: ['count.do'],
  orders: ['orders.manage', 'orders.receive'],
  invoices: ['invoices'],
  transfers: ['transfers'],
  products: ['catalog.manage'],
  suppliers: ['catalog.manage'],
  locations: ['catalog.manage'],
  categories: ['catalog.manage'],
  units: ['catalog.manage'],
  movements: ['movements.view'],
  reconciliation: ['admin'],
  reports: ['movements.view', 'export'],
  production: ['production'],
  pastry: ['pastry'],
  showcase: ['stock.move'],
  salon: ['salon'],
  kitchen: ['salon'],
  fiscal: ['billing'],
  salonConfig: ['admin'],
  diagnostics: ['admin'],
  export: ['export'],
  // Respaldo (guardar todo, cargar un respaldo, restablecer de cero): sólo el dueño de la cuenta.
  backup: ['owner'],
  integrations: ['admin'],
  cloud: ['admin'],
  users: ['admin'],
  settings: ['admin'],
};

/**
 * Etiqueta para las barras: si la persona renombró el módulo en Configuración se respeta su
 * nombre; si no, se usa la versión corta ("Remitos" en vez de "Remitos internos").
 */
export function navLabel(settings: Settings, key: ModuleKey): string {
  const custom = settings.menu.find((m) => m.key === key)?.label;
  const def = MODULES.find((m) => m.key === key)?.label;
  if (custom && custom !== def) return custom;
  return SHORT_LABEL[key] ?? def ?? key;
}

/** Módulos visibles para esta persona, en el orden del menú configurado. */
export function visibleModules(settings: Settings, canAny: (p: Access[]) => boolean): ModuleKey[] {
  return settings.menu.filter((m) => m.visible && moduleOn(settings, m.key) && (m.key !== 'integrations' || maxirestOn(settings)) && canAny(MODULE_PERMISSIONS[m.key])).map((m) => m.key);
}

const PRODUCTION_LINES: ModuleKey[] = ['production', 'pastry'];
/**
 * Quien usa una sola cosa (p. ej. el panadero: Producción y Pastelería) entra directo ahí y
 * nunca ve "sin permiso". Devuelve ese módulo de inicio, o undefined si usa varias secciones.
 */
export function soleModule(visible: ModuleKey[]): ModuleKey | undefined {
  const list = visible.filter((k) => k !== 'settings');
  if (list.length === 1) return list[0];
  // Mozos: Salón y Cocina.
  if (list.length > 1 && list.every((k) => SALON_MODULES.has(k))) return list.includes('salon') ? 'salon' : list[0];
  return list.length > 1 && list.every((k) => PRODUCTION_LINES.includes(k)) ? list[0] : undefined;
}

/** Barra superior (computadora): los fijados, en el orden del menú; el resto queda en "Más". */
export function topNavModules(settings: Settings, visible: ModuleKey[]) {
  const pinned = new Set(settings.navTop ?? []);
  let top = visible.filter((k) => pinned.has(k));
  // Usuarios con pocas secciones (p. ej. sólo Producción): se muestran directo en la barra.
  if (!top.length) top = visible.filter((k) => k !== 'settings').slice(0, 8);
  return { top, more: visible.filter((k) => !top.includes(k) && k !== 'settings') };
}

/** Barra inferior (celular): hasta 4 módulos + "Más". */
export function bottomNavModules(settings: Settings, visible: ModuleKey[]): ModuleKey[] {
  const allowed = new Set(visible);
  const list = (settings.navBottom ?? []).filter((k) => allowed.has(k)).slice(0, 4);
  if (!list.length) return visible.filter((k) => k !== 'settings').slice(0, 4);
  // Si algún fijado quedó oculto (p. ej. un módulo retirado), se completa con los siguientes del menú.
  if (list.length < 4 && (settings.navBottom ?? []).some((k) => !allowed.has(k))) {
    const prefer: ModuleKey[] = ['count', 'production', 'invoices'];
    for (const k of [...prefer.filter((x) => allowed.has(x)), ...visible]) if (list.length < 4 && k !== 'settings' && !list.includes(k)) list.push(k);
    const order = new Map(visible.map((k, i) => [k, i]));
    list.sort((a, b) => order.get(a)! - order.get(b)!);
  }
  return list;
}

// ───────────── Secciones (barra lateral de la computadora + pestañas) ─────────────

export interface Section {
  key: string;
  icon: LucideIcon;
  /** Nombre fijo; si falta se usa el nombre (personalizable) del primer módulo. */
  label?: string;
  modules: ModuleKey[];
  /** Va abajo en la barra lateral (configuración). */
  bottom?: boolean;
  /** Grupo del menú (como en Fudo): Ventas, Productos, Stock, Compras, Reportes, Administración. */
  group?: MenuGroup;
}

/** Grupos del menú, ordenados como en Fudo; Orillas suma el grupo Stock. */
export type MenuGroup = 'ventas' | 'productos' | 'stock' | 'conteos' | 'compras' | 'reportes' | 'respaldo' | 'admin';
export const MENU_GROUPS: { key: MenuGroup; label: string }[] = [
  { key: 'ventas', label: 'Ventas' },
  { key: 'productos', label: 'Productos' },
  { key: 'stock', label: 'Stock' },
  { key: 'conteos', label: 'Conteos' },
  { key: 'compras', label: 'Compras y gastos' },
  { key: 'reportes', label: 'Reportes' },
  { key: 'respaldo', label: 'Respaldo' },
  { key: 'admin', label: 'Administración' },
];

/** Cada sección agrupa módulos relacionados, que se muestran como pestañas arriba. */
export const SECTIONS: Section[] = [
  { key: 'inicio', icon: Home, modules: ['dashboard'] },
  { key: 'stock', icon: Boxes, modules: ['stock', 'movements', 'reconciliation'], group: 'stock' },
  // Conteos: apartado propio en el menú (pedido 11/12/2026), no escondido dentro de Stock.
  { key: 'conteos', icon: ClipboardCheck, label: 'Conteos', modules: ['count'], group: 'conteos' },
  // Panadería y Pastelería van juntas: una sola entrada en el menú y, adentro, se elige cuál.
  { key: 'produccion', icon: ChefHat, modules: ['production', 'pastry'], group: 'stock' },
  { key: 'camara', icon: Snowflake, modules: ['showcase'], group: 'stock' },
  { key: 'productos', icon: Package, modules: ['products', 'categories', 'units', 'locations'], group: 'productos' },
  { key: 'compras', icon: Receipt, label: 'Compras', modules: ['invoices', 'orders', 'suppliers'], group: 'compras' },
  // Respaldo: guardar todo en una carpeta / pen drive y restablecer de cero (pedido 11/12/2026).
  { key: 'respaldo', icon: HardDrive, label: 'Respaldo', modules: ['backup'], group: 'respaldo' },
  { key: 'config', icon: SettingsIcon, modules: ['settings', 'users', 'cloud', 'export', 'integrations', 'diagnostics'], bottom: true, group: 'admin' },
];

export interface VisibleSection extends Section {
  label: string;
  /** Módulos de la sección que esta persona puede ver, en el orden del menú configurado. */
  tabs: ModuleKey[];
}

/** Secciones con al menos un módulo visible para esta persona. */
export function visibleSections(settings: Settings, visible: ModuleKey[]): VisibleSection[] {
  const order = new Map(visible.map((k, i) => [k, i]));
  return SECTIONS.map((s) => {
    const tabs = s.modules.filter((k) => order.has(k)).sort((a, b) => order.get(a)! - order.get(b)!);
    // Configuración siempre primero dentro de su sección.
    if (s.key === 'config') tabs.sort((a, b) => Number(b === 'settings') - Number(a === 'settings'));
    // Compras: primero Facturas (lo de todos los días), después Pedidos y Proveedores.
    if (s.key === 'compras') tabs.sort((a, b) => s.modules.indexOf(a) - s.modules.indexOf(b));
    const first = s.modules.find((k) => order.has(k)) ?? s.modules[0];
    return { ...s, tabs, label: s.label ?? navLabel(settings, first) };
  }).filter((s) => s.tabs.length > 0);
}

/** Módulo de la ruta actual (la ruta más específica que coincide). */
export function moduleOfPath(pathname: string): ModuleKey | undefined {
  let best: ModuleKey | undefined;
  for (const [k, path] of Object.entries(MODULE_PATH) as [ModuleKey, string][]) {
    const hit = path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
    if (hit && (!best || path.length > MODULE_PATH[best].length)) best = k;
  }
  return best;
}

// ───────────── Áreas: Stock y Salón ─────────────

/**
 * La app tiene dos áreas, cada una con su menú: Stock (inventario, producción, facturas de
 * proveedores) y Salón (mesas, mostrador, cocina, caja, carta, comprobantes y su configuración).
 * Quien sólo usa el Salón (mozos, cocina) entra directo ahí y no ve el área de Stock.
 */
export type Area = 'stock' | 'salon';
export const SALON_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>(['salon', 'kitchen', 'fiscal', 'salonConfig']);
export const AREA_LABEL: Record<Area, string> = { stock: 'Stock', salon: 'Salón' };
export const AREA_ICON: Record<Area, LucideIcon> = { stock: Boxes, salon: UtensilsCrossed };
/** Área de cada módulo. El Inicio es de las dos (es el tablero para entrar a todo): no cambia el área. */
export const areaOfModule = (k?: ModuleKey): Area | undefined => (!k || k === 'dashboard' ? undefined : SALON_MODULES.has(k) ? 'salon' : 'stock');

/** Entradas del menú del Salón: cada vista es una sección propia. */
export interface SalonItem { key: string; label: string; icon: LucideIcon; to: string; module: ModuleKey; perms?: Permission[]; bottom?: boolean; group?: MenuGroup }
export const SALON_NAV: SalonItem[] = [
  { key: 'inicio', label: 'Inicio', icon: Home, to: '/', module: 'dashboard' },
  { key: 'mesas', label: 'Mesas', icon: Armchair, to: '/salon', module: 'salon', group: 'ventas' },
  { key: 'mostrador', label: 'Mostrador', icon: Store, to: '/salon?vista=mostrador', module: 'salon', group: 'ventas' },
  { key: 'cocina', label: 'Cocina', icon: CookingPot, to: '/cocina', module: 'kitchen', group: 'ventas' },
  { key: 'caja', label: 'Caja', icon: Wallet, to: '/salon?vista=caja', module: 'salon', perms: ['billing', 'admin'], group: 'ventas' },
  { key: 'cuentas', label: 'Cta. corriente', icon: BookUser, to: '/salon?vista=cuentas', module: 'salon', perms: ['billing', 'admin'], group: 'ventas' },
  { key: 'hoy', label: 'Ventas de hoy', icon: BarChart3, to: '/salon?vista=hoy', module: 'salon', group: 'ventas' },
  { key: 'comprobantes', label: 'Comprobantes', icon: ReceiptText, to: '/comprobantes', module: 'fiscal', group: 'ventas' },
  { key: 'carta', label: 'Carta', icon: BookOpen, to: '/salon?vista=carta', module: 'salon', group: 'productos' },
  { key: 'reportes', label: 'Reportes', icon: LineChart, to: '/salon?vista=reportes', module: 'salon', perms: ['billing', 'admin'], group: 'reportes' },
  { key: 'config', label: 'Configuración', icon: SettingsIcon, to: '/salon/configuracion', module: 'salonConfig', bottom: true, group: 'admin' },
];
export const SALON_VIEWS = ['mesas', 'mostrador', 'caja', 'cuentas', 'carta', 'hoy', 'reportes'] as const;
export type SalonView = (typeof SALON_VIEWS)[number];

export function salonItems(visible: ModuleKey[], canAny: (p: Access[]) => boolean): SalonItem[] {
  const v = new Set(visible);
  return SALON_NAV.filter((i) => v.has(i.module) && (!i.perms || canAny(i.perms)));
}

/** Entrada del Salón que corresponde a la ruta actual. */
export function activeSalonItem(pathname: string, search: string): string | undefined {
  if (pathname === '/') return 'inicio';
  if (pathname.startsWith('/salon/configuracion')) return 'config';
  if (pathname.startsWith('/cocina')) return 'cocina';
  if (pathname.startsWith('/comprobantes')) return 'comprobantes';
  if (pathname === '/salon' || pathname.startsWith('/salon/')) {
    const v = new URLSearchParams(search).get('vista');
    return v && (SALON_VIEWS as readonly string[]).includes(v) ? v : 'mesas';
  }
  return undefined;
}

/** Áreas a las que tiene acceso la persona. */
export function areasFor(visible: ModuleKey[]): Area[] {
  // Primero el Salón y después el Stock.
  const out: Area[] = [];
  if (visible.some((k) => SALON_MODULES.has(k))) out.push('salon');
  if (visible.some((k) => !SALON_MODULES.has(k) && k !== 'settings' && k !== 'dashboard')) out.push('stock');
  return out;
}

/** Adónde lleva cada área al elegirla. */
export function areaHome(area: Area, visible: ModuleKey[], canAny: (p: Access[]) => boolean): string {
  if (area === 'salon') return salonItems(visible, canAny).find((i) => i.key !== 'inicio')?.to ?? '/salon';
  if (visible.includes('dashboard')) return '/';
  const first = visible.find((k) => !SALON_MODULES.has(k));
  return first ? MODULE_PATH[first] : '/';
}

const AREA_KEY = 'sm.area';
export function readArea(): Area | undefined {
  try { const a = localStorage.getItem(AREA_KEY); return a === 'salon' || a === 'stock' ? a : undefined; } catch { return undefined; }
}
export function writeArea(a: Area) {
  try { localStorage.setItem(AREA_KEY, a); } catch { /* sin almacenamiento */ }
}

// ───────────── Menú completo (como Fudo) ─────────────

/** Una entrada del menú: a dónde lleva y en qué grupo va. */
export interface MenuEntry { key: string; label: string; icon: LucideIcon; to: string; area: Area; group: MenuGroup }
export interface MenuGroupEntries { key: MenuGroup; label: string; entries: MenuEntry[] }

/**
 * Todo lo que puede usar esta persona, agrupado como en Fudo (Ventas, Productos, Stock, Compras y
 * gastos, Reportes, Administración). Lo usan la barra de arriba (computadora) y el Inicio (celular).
 */
export function menuGroups(settings: Settings, visible: ModuleKey[], canAny: (p: Access[]) => boolean): MenuGroupEntries[] {
  const groups = new Map<MenuGroup, MenuEntry[]>(MENU_GROUPS.map((g) => [g.key, []]));
  for (const i of salonItems(visible, canAny)) {
    if (i.key === 'inicio' || !i.group) continue;
    groups.get(i.group)!.push({ key: `s-${i.key}`, label: i.key === 'config' ? 'Configuración del salón' : i.label, icon: i.icon, to: i.to, area: 'salon', group: i.group });
  }
  if (visible.includes('dashboard')) groups.get('reportes')!.push({ key: 'resumen', label: 'Resumen del día', icon: LayoutDashboard, to: MODULE_PATH.dashboard, area: 'stock', group: 'reportes' });
  for (const sec of visibleSections(settings, visible.filter((k) => !SALON_MODULES.has(k)))) {
    if (!sec.group) continue;
    // Panadería y Pastelería: una sola entrada que lleva a la primera (adentro se cambia).
    if (sec.key === 'produccion' && sec.tabs.length > 1) {
      groups.get(sec.group)!.push({ key: sec.tabs[0], label: bakeryLabel(settings), icon: MODULE_ICON[sec.tabs[0]], to: MODULE_PATH[sec.tabs[0]], area: 'stock', group: sec.group });
      continue;
    }
    for (const k of sec.tabs) {
      groups.get(sec.group)!.push({ key: k, label: k === 'settings' ? 'Configuración general' : k === 'products' ? 'Productos e insumos' : navLabel(settings, k), icon: MODULE_ICON[k], to: MODULE_PATH[k], area: 'stock', group: sec.group });
    }
    if (sec.key === 'stock' && sec.tabs.includes('stock')) groups.get('reportes')!.push({ key: 'consumo', label: 'Consumo y mermas', icon: TrendingDown, to: '/stock/consumo', area: 'stock', group: 'reportes' });
  }
  // Si se renombró el menú de stock (p. ej. "Inventario"), el grupo usa ese nombre.
  return MENU_GROUPS.map((g) => ({ ...g, label: g.key === 'stock' ? navLabel(settings, 'stock') : g.label, entries: groups.get(g.key)! })).filter((g) => g.entries.length);
}

/** Nombre de la entrada que junta Panadería y Pastelería (respeta los nombres personalizados). */
export const bakeryLabel = (settings: Settings) => `${navLabel(settings, 'production')} y ${navLabel(settings, 'pastry').toLocaleLowerCase('es')}`;

/** Si la pantalla no tiene entrada propia (Pastelería, que va junto con Panadería), la de su sección. */
export function resolveMenuKey(groups: MenuGroupEntries[], key: string | undefined): string | undefined {
  if (!key || groups.some((g) => g.entries.some((e) => e.key === key))) return key;
  const sec = SECTIONS.find((s) => (s.modules as string[]).includes(key));
  return sec?.modules.find((m) => groups.some((g) => g.entries.some((e) => e.key === m))) ?? key;
}

/** Entrada del menú que corresponde a la pantalla actual. */
export function activeMenuKey(pathname: string, search: string): string | undefined {
  if (pathname === '/') return 'resumen';
  if (pathname.startsWith('/stock/consumo')) return 'consumo';
  const salon = activeSalonItem(pathname, search);
  if (salon) return `s-${salon}`;
  return moduleOfPath(pathname);
}
