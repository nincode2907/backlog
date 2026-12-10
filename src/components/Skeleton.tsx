// Khung xương khi trang đang tải dữ liệu lần đầu.
export function PageSkeleton({ label, stats = 4, rows = 8, cards = 0 }: { label: string; stats?: number; rows?: number; cards?: number }) {
  return (
    <div className="skeleton-page" aria-busy="true" aria-label={`Đang tải ${label}`}>
      <div className="page-head">
        <div className="page-head-top">
          <span className="chip">{label}</span>
          <span className="sk sk-line" style={{ width: 180 }} />
        </div>
        <span className="sk sk-title" />
        <span className="sk sk-line" style={{ width: '55%' }} />
        <span className="sk sk-pills" />
      </div>
      {stats > 0 && (
        <div className="stats">
          {Array.from({ length: stats }, (_, i) => (
            <span key={i} className="sk sk-stat" />
          ))}
        </div>
      )}
      {cards > 0 && (
        <div className="cards">
          {Array.from({ length: cards }, (_, i) => (
            <span key={i} className="sk sk-card" />
          ))}
        </div>
      )}
      <div className="rows">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className="sk sk-row" style={{ opacity: 1 - i * 0.08 }} />
        ))}
      </div>
      <p className="loading-hint">
        <span className="spinner" /> Đang tải {label.toLowerCase()}…
      </p>
    </div>
  );
}
