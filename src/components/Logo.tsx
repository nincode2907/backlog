// Logo dùng chung với favicon (src/app/icon.svg): ba cột kanban tăng dần và dấu tick hoàn tất.
export function Logo({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id="logo-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4f7dff" />
          <stop offset="0.55" stopColor="#2bb3c0" />
          <stop offset="1" stopColor="#8a5cf6" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#logo-bg)" />
      <rect x="13" y="30" width="8" height="21" rx="3" fill="#fff" fillOpacity="0.55" />
      <rect x="25" y="22" width="8" height="29" rx="3" fill="#fff" fillOpacity="0.75" />
      <rect x="37" y="14" width="8" height="37" rx="3" fill="#fff" fillOpacity="0.95" />
      <circle cx="47" cy="44" r="10" fill="#0b1030" />
      <path d="M42.5 44.2l3.2 3.2 6-6.4" fill="none" stroke="#7fe0b0" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
