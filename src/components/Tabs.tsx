'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

// Tab chuyển ngay phía trình duyệt (nội dung các tab đã render sẵn), URL vẫn cập nhật ?tab= để chia sẻ/quay lại.
const TabContext = createContext<{ tab: string; setTab: (tab: string) => void }>({ tab: '', setTab: () => {} });

export function TabsProvider({ initial, defaultTab, children }: { initial: string; defaultTab: string; children: ReactNode }) {
  const [tab, setTabState] = useState(initial);
  const setTab = (next: string) => {
    setTabState(next);
    const url = new URL(location.href);
    if (next === defaultTab) url.searchParams.delete('tab');
    else url.searchParams.set('tab', next);
    history.replaceState(history.state, '', url);
  };
  // Đổi trang/tab bằng nút lùi hoặc link khác: đồng bộ lại theo URL.
  useEffect(() => setTabState(initial), [initial]);
  return <TabContext.Provider value={{ tab, setTab }}>{children}</TabContext.Provider>;
}

export function TabBar({ tabs }: { tabs: Array<{ key: string; label: string; count?: number }> }) {
  const { tab, setTab } = useContext(TabContext);
  return (
    <div className="pills" role="tablist">
      {tabs.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={tab === item.key}
          className={`pill${tab === item.key ? ' is-active' : ''}`}
          onClick={() => setTab(item.key)}
        >
          {item.label} {item.count !== undefined && <span className="pill-count">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ name, children }: { name: string; children: ReactNode }) {
  const { tab } = useContext(TabContext);
  return (
    <div role="tabpanel" hidden={tab !== name} className="tab-panel">
      {children}
    </div>
  );
}
