/**
 * 卡通头像：按 ID 固定挑一个小动物和底色，右下角是名字的首字母。
 */
const PALETTE = ['#ffb547', '#7cc6fe', '#b39ddb', '#80cbc4', '#f48fb1', '#a5d6a7', '#ffcc80', '#90caf9'];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function Face({ kind }: { kind: number }) {
  const eyes = (
    <>
      <circle cx="15.5" cy="22" r="1.9" fill="#1d2433" />
      <circle cx="24.5" cy="22" r="1.9" fill="#1d2433" />
      <circle cx="16.1" cy="21.3" r="0.6" fill="#fff" />
      <circle cx="25.1" cy="21.3" r="0.6" fill="#fff" />
    </>
  );
  const blush = (
    <>
      <ellipse cx="12.5" cy="26" rx="2" ry="1.2" fill="#ff8a8a" opacity="0.45" />
      <ellipse cx="27.5" cy="26" rx="2" ry="1.2" fill="#ff8a8a" opacity="0.45" />
    </>
  );
  switch (kind) {
    case 0: // 柴犬
      return (
        <>
          <path d="M8 16 10 5 17 11Z M32 16 30 5 23 11Z" fill="#e8913a" />
          <circle cx="20" cy="23" r="12" fill="#f2a24a" />
          <ellipse cx="20" cy="27.5" rx="7.5" ry="5.5" fill="#fff6e8" />
          {eyes}
          <ellipse cx="20" cy="25.5" rx="1.8" ry="1.2" fill="#1d2433" />
          {blush}
        </>
      );
    case 1: // 猫
      return (
        <>
          <path d="M8.5 17 9.5 5.5 18 12Z M31.5 17 30.5 5.5 22 12Z" fill="#8d96a8" />
          <circle cx="20" cy="23" r="12" fill="#a7b0c2" />
          {eyes}
          <path d="M18.8 25.5h2.4L20 27Z" fill="#ff8fa3" />
          <path d="M8 25h6M8 27.5h6M26 25h6M26 27.5h6" stroke="#5c6474" strokeWidth="0.7" />
          {blush}
        </>
      );
    case 2: // 熊
      return (
        <>
          <circle cx="10" cy="12" r="5" fill="#8a5a3c" />
          <circle cx="30" cy="12" r="5" fill="#8a5a3c" />
          <circle cx="20" cy="23" r="12" fill="#a06b48" />
          <ellipse cx="20" cy="27" rx="6" ry="4.5" fill="#d9b08c" />
          {eyes}
          <ellipse cx="20" cy="25.5" rx="1.7" ry="1.2" fill="#1d2433" />
        </>
      );
    case 3: // 兔子
      return (
        <>
          <ellipse cx="14" cy="8" rx="3" ry="8" fill="#f3f3f6" />
          <ellipse cx="26" cy="8" rx="3" ry="8" fill="#f3f3f6" />
          <ellipse cx="14" cy="8" rx="1.4" ry="5.5" fill="#ffc2d1" />
          <ellipse cx="26" cy="8" rx="1.4" ry="5.5" fill="#ffc2d1" />
          <circle cx="20" cy="24" r="11.5" fill="#fafafc" />
          {eyes}
          <path d="M18.8 26h2.4L20 27.4Z" fill="#ff8fa3" />
          {blush}
        </>
      );
    case 4: // 熊猫
      return (
        <>
          <circle cx="10.5" cy="12.5" r="4.5" fill="#22252b" />
          <circle cx="29.5" cy="12.5" r="4.5" fill="#22252b" />
          <circle cx="20" cy="23" r="12" fill="#fafafa" />
          <ellipse cx="15" cy="22" rx="3.4" ry="4" fill="#22252b" transform="rotate(-20 15 22)" />
          <ellipse cx="25" cy="22" rx="3.4" ry="4" fill="#22252b" transform="rotate(20 25 22)" />
          <circle cx="15.3" cy="21.6" r="1.1" fill="#fff" />
          <circle cx="24.7" cy="21.6" r="1.1" fill="#fff" />
          <ellipse cx="20" cy="26.5" rx="1.6" ry="1.1" fill="#22252b" />
        </>
      );
    case 5: // 狐狸
      return (
        <>
          <path d="M7 18 9 3.5 18 11Z M33 18 31 3.5 22 11Z" fill="#e0662e" />
          <path d="M9.5 15 10.2 7.5 15.5 11.5Z M30.5 15 29.8 7.5 24.5 11.5Z" fill="#fff1e6" />
          <circle cx="20" cy="23" r="12" fill="#f07a3a" />
          <path d="M8.5 25c3 6 8 8.5 11.5 8.5S28.5 31 31.5 25c-3 1.5-7.5 1-11.5 4.5C16 26 11.5 26.5 8.5 25Z" fill="#fff6ef" />
          {eyes}
          <ellipse cx="20" cy="26.8" rx="1.6" ry="1.1" fill="#1d2433" />
        </>
      );
    case 6: // 青蛙
      return (
        <>
          <circle cx="13" cy="13" r="5.5" fill="#5fbf6a" />
          <circle cx="27" cy="13" r="5.5" fill="#5fbf6a" />
          <circle cx="20" cy="24" r="11.5" fill="#6fcf7a" />
          <circle cx="13" cy="13" r="2.6" fill="#fff" />
          <circle cx="27" cy="13" r="2.6" fill="#fff" />
          <circle cx="13.4" cy="13.4" r="1.4" fill="#1d2433" />
          <circle cx="27.4" cy="13.4" r="1.4" fill="#1d2433" />
          <path d="M15 26.5q5 3.5 10 0" stroke="#2e6b35" strokeWidth="1.2" fill="none" strokeLinecap="round" />
          {blush}
        </>
      );
    default: // 小鸡
      return (
        <>
          <path d="M18 9q2-5 4 0M20 9q3-4 4 1" stroke="#f2b600" strokeWidth="1.6" fill="none" strokeLinecap="round" />
          <circle cx="20" cy="23" r="12" fill="#ffd84d" />
          {eyes}
          <path d="M17.5 25.5h5L20 28.5Z" fill="#f28c28" />
          {blush}
        </>
      );
  }
}

export function Avatar({ id, name, size = 32, ring }: { id: string; name: string; size?: number; ring?: string }) {
  const h = hash(id);
  const kind = h % 8;
  const bg = PALETTE[(h >>> 3) % PALETTE.length];
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? '?';
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 40 40" aria-label={name} role="img" style={ring ? { boxShadow: `0 0 0 2px ${ring}` } : undefined}>
      <circle cx="20" cy="20" r="20" fill={bg} />
      <g transform="translate(0 1)">
        <Face kind={kind} />
      </g>
      <circle cx="31.5" cy="31.5" r="7.5" fill="#1d2433" stroke="#fff" strokeWidth="1.5" />
      <text x="31.5" y="34.6" textAnchor="middle" fontSize="9" fontWeight="700" fill="#fff" fontFamily="-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif">
        {letter}
      </text>
    </svg>
  );
}
