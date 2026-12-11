import { Boxes, ChevronLeft, ClipboardCheck, ChevronRight, CloudOff, HardDrive, LayoutGrid, LineChart, Package, Receipt, Search, Settings as SettingsIcon, Sparkles, UploadCloud, type LucideIcon } from 'lucide-react';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { GlobalSearch } from '../components/GlobalSearch';
import { Logo } from '../components/Logo';
import { useIntegration, useOnline, usePendingJobs } from '../hooks/useData';
import { syncPending } from '../integrations/integrationService';
import { UpdatePrompt } from '../pwa/UpdatePrompt';
import { useFeedback } from '../store/feedback';
import { useSettings } from '../store/settings';
import { salonOn } from '../services/settingsService';
import {
  AREA_ICON, AREA_LABEL, MODULE_ICON, MODULE_PATH, SALON_MODULES, activeMenuKey, resolveMenuKey, activeSalonItem, areaHome, areaOfModule, areasFor, bottomNavModules, menuGroups, moduleOfPath, navLabel, readArea, salonItems,
  soleModule, visibleModules, visibleSections, writeArea, type Area, type MenuEntry, type MenuGroup, type MenuGroupEntries, type SalonItem,
} from './modules';
import { useAutoSync } from '../hooks/useAutoSync';
import { SyncBadge } from '../components/SyncBadge';
import { UserMenu } from '../components/auth/UserMenu';
import { InstallAppButton } from '../components/InstallAppButton';
import { useSession } from '../store/session';
import { DESKTOP_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { useAssistantAvailable } from '../store/assistant';
import type { ModuleKey } from '../models';
import { LocalChip, LocalGate } from '../components/locales/LocalGate';
import { useLocalScope } from '../services/localScope';

/**
 * Estructura de la app:
 * - Computadora (≥ 1024 px), como Fudo: barra de arriba con Salón, Mostrador, Cocina y Caja a mano
 *   y los grupos (Productos, Stock, Compras, Reportes, Configuración); debajo, las pantallas del grupo.
 * - Celular/tablet: encabezado compacto, pestañas de la sección y barra inferior fija (4 módulos + "Más").
 */
export function AppLayout() {
  const settings = useSettings();
  const online = useOnline();
  const pending = usePendingJobs();
  const integration = useIntegration();
  const { run } = useFeedback();
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  useAutoSync();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    const onOpen = () => setSearchOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('sm:open-search', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('sm:open-search', onOpen);
    };
  }, []);

  // Llaves obligatorias: en Chrome reciente scrollTo() devuelve una Promise y React
  // la trataría como función de limpieza ("l is not a function" al navegar).
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const { canAny, can, user } = useSession();
  const visible = visibleModules(settings, canAny);
  const navigate = useNavigate();
  // Al entrar alguien que usa una sola sección (p. ej. el panadero), se abre directo esa.
  const single = soleModule(visible);
  useEffect(() => {
    // El asistente y la ayuda también los puede abrir.
    if (single && !visible.some((k) => location.pathname === MODULE_PATH[k]) && !/^\/(asistente|ayuda|acerca)/.test(location.pathname)) navigate(MODULE_PATH[single], { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo al cambiar de usuario
  }, [user?.id, single]);
  const current = moduleOfPath(location.pathname);
  // Área (Stock o Salón): la de la pantalla actual; en pantallas comunes (asistente, ayuda), la última usada.
  const areas = areasFor(visible);
  // El área elegida a mano vive en estado (y en el almacenamiento): cambiarla redibuja aunque la ruta no cambie.
  const [picked, setPicked] = useState<Area | undefined>(() => readArea());
  const wanted: Area = areaOfModule(current) ?? picked ?? areas[0] ?? 'stock';
  const area: Area = areas.includes(wanted) ? wanted : areas[0] ?? 'stock';
  useEffect(() => { if (areaOfModule(current)) { writeArea(area); setPicked(area); } }, [area, current]);
  const stockVisible = visible.filter((k) => !SALON_MODULES.has(k));
  const sections = area === 'stock' ? visibleSections(settings, stockVisible) : [];
  const section = sections.find((sec) => current && sec.tabs.includes(current));
  const salon = area === 'salon' ? salonItems(visible, canAny) : [];
  const salonActive = activeSalonItem(location.pathname, location.search);
  const bottom = area === 'stock' ? bottomNavModules(settings, stockVisible) : [];
  const salonBottom = area === 'salon' ? pickSalonBottom(salon) : [];
  const home = areaHome(area, visible, canAny);
  const switchArea = (a: Area) => { writeArea(a); setPicked(a); navigate(areaHome(a, visible, canAny)); };
  const connected = integration && integration.mode !== 'disabled' && integration.mode !== 'excel' && integration.status !== 'desconectado';
  const assistant = useAssistantAvailable();
  // El local del equipo sólo importa para el Salón (mesas, carta, ventas, caja): sin Salón no se pide.
  const needsLocal = salonOn(settings) && (location.pathname === '/' || /^\/(salon(?!\/configuracion)|cocina|comprobantes)/.test(location.pathname));
  const menu = menuGroups(settings, visible, canAny);
  // El logo lleva al Salón (como Fudo); quien no usa el Salón vuelve a su inicio.
  const localScope = useLocalScope();
  // En la Central (todos los locales) el logo lleva al resumen con todos los locales.
  const brandHome = localScope.central && !localScope.current ? '/' : areas.includes('salon') ? areaHome('salon', visible, canAny) : home;
  const activeKey = resolveMenuKey(menu, activeMenuKey(location.pathname, location.search));
  // La barra tipo Fudo es de la computadora; en el celular están la barra inferior y "Más".
  const desktop = useMediaQuery(DESKTOP_QUERY);

  return (
    <div className="app">
      <a href="#contenido" className="skip-link" onClick={(e) => { e.preventDefault(); document.getElementById('contenido')?.focus(); }}>Saltar al contenido</a>
      <header className="topbar">
        <Link to={brandHome} className="brand" aria-label={`${settings.businessName} — ${brandHome === home && area !== 'salon' ? 'Inicio' : 'Salón'}`}>
          <Logo size={42} />
          <span className="brand-text">
            <span className="brand-name truncate">{settings.businessName}</span>
            {settings.subtitle && <span className="brand-sub truncate">{settings.subtitle}</span>}
          </span>
        </Link>

        {desktop && <MainNav groups={menu} active={activeKey} />}
        <span className="grow topbar-spacer" />
        {!desktop && areas.length > 1 && <AreaSwitch area={area} onChange={switchArea} className="area-switch-top" />}
        {can('stock.view') && (
          <button type="button" className="search-trigger" onClick={() => setSearchOpen(true)} aria-label="Buscar (Ctrl+K)">
            <Search size={18} aria-hidden />
            <span className="search-trigger-text">Buscar…</span>
            <kbd className="search-trigger-kbd">Ctrl K</kbd>
          </button>
        )}
        {assistant && (
          <NavLink to="/asistente" className="asst-trigger" aria-label="Asistente IA" title="Asistente IA">
            <Sparkles size={18} aria-hidden />
            <span className="asst-trigger-text">Asistente</span>
          </NavLink>
        )}
        {salonOn(settings) && <LocalChip />}
        <InstallAppButton />
        <SyncBadge compact />
        <UserMenu />
      </header>

      {desktop && <SubNav groups={menu} active={activeKey} />}
      {/* Configuración no lleva pestañas: todo se elige desde sus tarjetas (antes estaba repetido arriba y abajo). */}
      {!desktop && section && section.key !== 'config' && section.key !== 'produccion' && section.tabs.length > 1 && <SectionTabs tabs={section.tabs} label={section.label} />}

      <UpdatePrompt />
      {!online && (
        <div className="banner banner-offline" role="status">
          <CloudOff size={16} aria-hidden /> Sin conexión. Podés seguir trabajando: todo se guarda en este dispositivo.
        </div>
      )}
      {online && connected && pending > 0 && (
        <div className="banner banner-offline" role="status">
          <UploadCloud size={16} aria-hidden />
          <span className="grow">Movimientos pendientes de sincronizar: {pending}</span>
          <button type="button" className="btn btn-sm" onClick={() => run(syncPending, 'Sincronización de pendientes finalizada')}>
            Sincronizar pendientes
          </button>
        </div>
      )}

      <main id="contenido" className="main" tabIndex={-1}>
        {section?.key === 'config' && current !== 'settings' && (
          <Link to="/configuracion" className="back-link"><ChevronLeft size={18} aria-hidden /> Configuración</Link>
        )}
        <Suspense fallback={<p className="muted" aria-busy="true">Cargando…</p>}>
          {/* Con locales, el Salón (mesas, ventas, caja, comprobantes) sólo se usa en el local del equipo. */}
          {needsLocal ? <LocalGate><Outlet /></LocalGate> : <Outlet />}
        </Suspense>
      </main>

      <nav className="bottom-nav" aria-label="Navegación inferior">
        {bottom.map((k) => {
          const Icon = MODULE_ICON[k];
          return (
            <NavLink key={k} to={MODULE_PATH[k]} end={k === 'dashboard'}>
              <Icon size={23} aria-hidden />
              <span>{navLabel(settings, k)}</span>
            </NavLink>
          );
        })}
        {salonBottom.map((i) => {
          const Icon = i.icon;
          return (
            <Link key={i.key} to={i.to} className={salonActive === i.key ? 'active' : undefined} aria-current={salonActive === i.key ? 'page' : undefined}>
              <Icon size={23} aria-hidden />
              <span>{i.label}</span>
            </Link>
          );
        })}
        <NavLink to="/mas">
          <LayoutGrid size={23} aria-hidden />
          <span>Más</span>
        </NavLink>
      </nav>
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}

/** Barra inferior del Salón: Mesas, Mostrador, Cocina y Caja (o lo que la persona pueda ver). */
function pickSalonBottom(items: SalonItem[]): SalonItem[] {
  const prefer = ['inicio', 'mesas', 'mostrador', 'cocina', 'caja', 'comprobantes', 'carta'];
  return prefer.map((k) => items.find((i) => i.key === k)).filter((i): i is SalonItem => !!i).slice(0, 4);
}

/** Selector de área: Stock o Salón. */
export function AreaSwitch({ area, onChange, className = '' }: { area: Area; onChange: (a: Area) => void; className?: string }) {
  return (
    <div className={`area-switch ${className}`} role="group" aria-label="Área">
      {(['salon', 'stock'] as Area[]).map((a) => {
        const Icon = AREA_ICON[a];
        return (
          <button key={a} type="button" className="area-switch-btn" aria-label={AREA_LABEL[a]} aria-pressed={area === a} onClick={() => onChange(a)}>
            <Icon size={16} aria-hidden />
            <span>{AREA_LABEL[a]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Accesos de la barra de arriba: lo de todos los días del Salón, uno por uno; el resto, por grupo. */
const QUICK = ['s-mesas', 's-mostrador', 's-cocina', 's-caja'];
const GROUP_ICON: Record<MenuGroup, LucideIcon> = { ventas: Boxes, productos: Package, stock: Boxes, conteos: ClipboardCheck, compras: Receipt, reportes: LineChart, respaldo: HardDrive, admin: SettingsIcon };
const GROUP_SHORT: Partial<Record<MenuGroup, string>> = { compras: 'Compras', admin: 'Configuración' };

interface TopItem { key: string; label: string; icon: LucideIcon; to: string; area: Area; keys: string[] }

/** Lo que va en la barra de arriba (computadora), como en Fudo. */
function topItems(groups: MenuGroupEntries[]): TopItem[] {
  const all = groups.flatMap((g) => g.entries);
  const byKey = new Map(all.map((e) => [e.key, e]));
  const out: TopItem[] = [];
  const ventas = groups.find((g) => g.key === 'ventas');
  for (const k of QUICK) {
    const e = byKey.get(k);
    if (!e) continue;
    // "Salón" (las mesas) también queda marcado en el resto de Ventas (Cta. corriente, Comprobantes…).
    const keys = k === 's-mesas' ? (ventas?.entries.map((x) => x.key).filter((x) => !QUICK.includes(x) || x === 's-mesas') ?? [k]) : [k];
    out.push({ key: k, label: k === 's-mesas' ? 'Salón' : e.label, icon: e.icon, to: e.to, area: e.area, keys });
  }
  if (ventas && !byKey.has('s-mesas')) {
    const rest = ventas.entries.filter((e) => !QUICK.includes(e.key));
    if (rest.length) out.push({ key: 'g-ventas', label: 'Ventas', icon: rest[0].icon, to: rest[0].to, area: rest[0].area, keys: rest.map((e) => e.key) });
  }
  for (const g of groups) {
    if (g.key === 'ventas') continue;
    const first = g.entries[0];
    // Un grupo con una sola pantalla (p. ej. el panadero: sólo Panadería) muestra esa pantalla.
    if (g.entries.length === 1) out.push({ key: first.key, label: first.label, icon: first.icon, to: first.to, area: first.area, keys: [first.key] });
    else out.push({ key: `g-${g.key}`, label: GROUP_SHORT[g.key] ?? g.label, icon: GROUP_ICON[g.key], to: first.to, area: first.area, keys: g.entries.map((e) => e.key) });
  }
  return out;
}

/** Barra de arriba (computadora): Salón, Mostrador, Cocina, Caja y los grupos. */
function MainNav({ groups, active }: { groups: MenuGroupEntries[]; active?: string }) {
  const items = topItems(groups);
  const ref = useRef<HTMLElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  // Si no entra todo, aparecen flechas para correr la barra (y ver lo que sigue).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setEdge({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
    update();
    el.addEventListener('scroll', update, { passive: true });
    // También cuando cambia el ancho de los botones (fuentes que cargan, letra más grande…).
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const c of el.children) ro.observe(c, { box: 'border-box' });
    void document.fonts?.ready.then(update);
    window.addEventListener('resize', update);
    return () => { el.removeEventListener('scroll', update); window.removeEventListener('resize', update); ro.disconnect(); };
  }, [items.length]);
  // La sección activa siempre a la vista.
  useEffect(() => { ref.current?.querySelector<HTMLElement>('.main-nav-item.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active]);
  if (!items.length) return null;
  const move = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(160, (ref.current.clientWidth * 2) / 3), behavior: 'smooth' });
  return (
    <div className="main-nav-wrap">
      {edge.left && <button type="button" className="main-nav-arrow is-left" aria-label="Ver secciones anteriores" onClick={() => move(-1)}><ChevronLeft size={20} aria-hidden /></button>}
      <nav ref={ref} className="main-nav" aria-label="Menú principal">
        {items.map((i) => {
          const on = !!active && i.keys.includes(active);
          return (
            <Link key={i.key} to={i.to} className={`main-nav-item ${on ? 'active' : ''} ${i.key === 'g-admin' ? 'is-icon' : ''}`} aria-current={on ? 'page' : undefined} title={i.key === 'g-admin' ? i.label : undefined} onClick={() => writeArea(i.area)}>
              <i.icon size={18} aria-hidden />
              <span>{i.label}</span>
            </Link>
          );
        })}
      </nav>
      {edge.right && <button type="button" className="main-nav-arrow is-right" aria-label="Ver más secciones" onClick={() => move(1)}><ChevronRight size={20} aria-hidden /></button>}
    </div>
  );
}

/** Debajo de la barra (computadora): todas las pantallas del grupo en el que estás. */
function SubNav({ groups, active }: { groups: MenuGroupEntries[]; active?: string }) {
  const group = active ? groups.find((g) => g.entries.some((e) => e.key === active)) : undefined;
  if (!group || group.entries.length < 2) return null;
  return (
    <nav className="sub-nav" aria-label={`Menú: ${group.label}`}>
      {group.entries.map((e: MenuEntry) => (
        <Link key={e.key} to={e.to} className={`sub-nav-item ${e.key === active ? 'active' : ''}`} aria-current={e.key === active ? 'page' : undefined} onClick={() => writeArea(e.area)}>
          {e.label}
        </Link>
      ))}
    </nav>
  );
}

/** Pestañas con los módulos de la sección actual (p. ej. Productos · Familias · Unidades · Ubicaciones). */
function SectionTabs({ tabs, label }: { tabs: ModuleKey[]; label: string }) {
  const settings = useSettings();
  return (
    <nav className="section-tabs" aria-label={`Pestañas de ${label}`}>
      {tabs.map((k) => (
        <NavLink key={k} to={MODULE_PATH[k]} end={k === 'dashboard'} className="section-tab">
          {navLabel(settings, k)}
        </NavLink>
      ))}
    </nav>
  );
}
