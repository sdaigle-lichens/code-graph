/** The app icon, inline. Same drawing as scripts/make-icon.mjs (1024 canvas): change both together. */
export default function AppIcon({ size = 72 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="100 100 824 824" aria-hidden="true">
      <defs>
        <linearGradient id="app-icon-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0e74aa" />
          <stop offset="1" stopColor="#082f49" />
        </linearGradient>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#app-icon-bg)" />
      <path
        d="M512 520 300 330M512 520 716 292M512 520 760 610M512 520 330 734M716 292 760 610"
        stroke="#bae6fd"
        strokeOpacity="0.75"
        strokeWidth="22"
      />
      <circle cx="512" cy="520" r="92" fill="#fff" />
      <circle cx="300" cy="330" r="62" fill="#7dd3fc" />
      <circle cx="716" cy="292" r="54" fill="#a7f3d0" />
      <circle cx="760" cy="610" r="64" fill="#7dd3fc" />
      <circle cx="330" cy="734" r="56" fill="#fde097" />
    </svg>
  );
}
