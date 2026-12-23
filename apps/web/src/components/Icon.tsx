// Ícones do menu, desenhados aqui: sem biblioteca e sem internet.
const PATHS = {
  home: 'M4 11.5 12 5l8 6.5V20h-5v-5H9v5H4z',
  sell: 'M4 6v12M7.5 6v12M11 6v12M14 6v12M17 6v12M20 6v12',
  cash: 'M4 11.5a1.5 1.5 0 0 1 1.5-1.5h13a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM7 10V5h10v5M10 14.5h4',
  products: 'M9 3h6v3l1.5 3V20h-9V9L9 6zM7.5 12.5h9v4h-9',
  entry:
    'M3 7h11v9H3zM14 10h4l3 3v3h-7zM5.7 17.5a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0M15.2 17.5a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0',
  reports: 'M5 20v-6M10 20V9M15 20v-8M20 20V5',
  help: 'M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0M9.7 9.6a2.4 2.4 0 1 1 3.4 2.2c-.8.4-1.1.8-1.1 1.7M12 16.6v.1',
  settings:
    'M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
