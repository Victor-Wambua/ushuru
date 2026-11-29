/** Every screen, with the account that can open it. Shared by the accessibility, layout and screenshot runs. */
export interface View {
  name: string;
  /** Demo username, or null for a visitor. */
  as: string | null;
  hash: string;
}

export const VIEWS: View[] = [
  { name: 'home', as: null, hash: '/' },
  { name: 'pay', as: null, hash: '/pay' },
  { name: 'verify', as: null, hash: '/verify' },
  { name: 'signin', as: null, hash: '/signin' },
  { name: 'round', as: 'neema', hash: '/round' },
  { name: 'endofday', as: 'neema', hash: '/endofday' },
  { name: 'banking-collector', as: 'neema', hash: '/banking' },
  { name: 'dashboard', as: 'zawadi', hash: '/dashboard' },
  { name: 'dashboard-week', as: 'zawadi', hash: '/dashboard?view=week' },
  { name: 'dashboard-month', as: 'zawadi', hash: '/dashboard?view=month' },
  { name: 'banking', as: 'zawadi', hash: '/banking' },
  { name: 'exceptions', as: 'baraka', hash: '/exceptions' },
  { name: 'setup', as: 'baraka', hash: '/setup' },
  { name: 'records', as: 'baraka', hash: '/records' },
];

export const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920] as const;
