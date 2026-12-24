import React from 'react';
import { BookOpen, CalendarDays, FileStack, Home, Upload } from 'lucide-react';

export type MobileNavTabId = 'dashboard' | 'daily' | 'upload' | 'notebook' | 'submissions';

export interface MobileNavItemConfig {
  id: MobileNavTabId;
  label: string;
  isPrimaryCenter?: boolean;
}

const NAV_CONFIG: MobileNavItemConfig[] = [
  { id: 'dashboard', label: 'Home' },
  { id: 'daily', label: 'Daily' },
  { id: 'upload', label: 'Upload', isPrimaryCenter: true },
  { id: 'notebook', label: 'Notebook' },
  { id: 'submissions', label: 'Uploads' },
];

const SIDE_TAB_POSITIONS: Record<Exclude<MobileNavTabId, 'upload'>, number> = {
  dashboard: 0,
  daily: 1,
  notebook: 3,
  submissions: 4,
};

function NavIcon({ id, active }: { id: MobileNavTabId; active: boolean }) {
  const strokeWidth = active ? 2.35 : 1.9;
  switch (id) {
    case 'dashboard':
      return <Home className="w-[18px] h-[18px]" strokeWidth={strokeWidth} />;
    case 'daily':
      return <CalendarDays className="w-[18px] h-[18px]" strokeWidth={strokeWidth} />;
    case 'upload':
      return <Upload className="w-5 h-5" strokeWidth={2.4} />;
    case 'notebook':
      return <BookOpen className="w-[18px] h-[18px]" strokeWidth={strokeWidth} />;
    case 'submissions':
      return <FileStack className="w-[18px] h-[18px]" strokeWidth={strokeWidth} />;
  }
}

export function MobileBottomNav({
  activeTab,
  onSelect,
}: {
  activeTab: string;
  onSelect: (tab: MobileNavTabId) => void;
}) {
  const activeSideIndex =
    activeTab !== 'upload' && activeTab in SIDE_TAB_POSITIONS
      ? SIDE_TAB_POSITIONS[activeTab as Exclude<MobileNavTabId, 'upload'>]
      : null;

  return (
    <div className="lg:hidden fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pointer-events-none">
      <nav
        aria-label="Mobile quick navigation"
        className="pointer-events-auto relative mx-auto max-w-md rounded-[26px] border-[1.5px] border-[#1E1414] bg-[#FFFDF9]/98 px-1.5 py-1.5 shadow-[3px_4px_0px_#1E1414]"
      >
        <div className="relative grid grid-cols-5 items-center">
          {/* Smooth sliding pill indicator inspired by Katie Cooper / Forge Studio */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0.5 left-0 w-1/5 px-1 transition-all duration-300"
            style={{
              transform:
                activeSideIndex !== null
                  ? `translate3d(${activeSideIndex * 100}%, 0, 0)`
                  : 'translate3d(200%, 0, 0) scale(0.75)',
              opacity: activeSideIndex !== null ? 1 : 0,
              transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <div className="h-full w-full rounded-[20px] border-[1.5px] border-[#1E1414] bg-[var(--sangrah-soft-pill,#FBF2DD)] shadow-[2px_2px_0px_#1E1414]" />
          </div>

          {NAV_CONFIG.map((item) => {
            const isActive = activeTab === item.id;

            if (item.isPrimaryCenter) {
              return (
                <div key={item.id} className="relative z-10 flex flex-col items-center justify-center">
                  <button
                    type="button"
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onSelect(item.id)}
                    className={`-mt-6 h-13 w-13 rounded-full border-[1.5px] border-[#1E1414] flex items-center justify-center transition-all duration-300 ${
                      isActive
                        ? 'bg-[#FF9939] text-[#1E1414] shadow-[2px_2px_0px_#1E1414] scale-105'
                        : 'bg-[var(--sangrah-primary,#603132)] text-white shadow-[3px_3px_0px_#1E1414] hover:brightness-110'
                    }`}
                    style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
                  >
                    <NavIcon id={item.id} active={isActive} />
                  </button>
                  <span
                    className={`mt-0.5 text-[10px] font-bold tracking-tight transition-colors duration-200 ${
                      isActive ? 'text-[var(--sangrah-primary,#603132)]' : 'text-[#4A3634]'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
                className="relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-[20px] px-1 py-1 transition-transform duration-300"
                style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
              >
                <span
                  className="transition-all duration-300"
                  style={{
                    transform: isActive ? 'translateY(-1px) scale(1.08)' : 'translateY(0) scale(1)',
                    color: isActive ? 'var(--sangrah-primary, #603132)' : '#6B5E58',
                    transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                >
                  <NavIcon id={item.id} active={isActive} />
                </span>
                <span
                  className={`text-[10.5px] leading-tight transition-all duration-250 ${
                    isActive
                      ? 'font-bold text-[var(--sangrah-primary,#603132)] opacity-100 translate-y-0'
                      : 'font-semibold text-[#6B5E58] opacity-85'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
