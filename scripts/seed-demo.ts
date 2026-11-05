// Dữ liệu giả để xem giao diện khi chưa có API key. Chỉ ghi vào DB trống hoặc DB demo.
import { getDb, inTransaction, setState } from '../src/lib/db.ts';

const db = getDb();
const foreign = db.prepare("SELECT COUNT(*) AS n FROM projects WHERE project_key NOT LIKE 'DEMO%'").get() as { n: number };
if (foreign.n > 0) {
  console.error('DB này chứa dữ liệu thật. Đặt DATA_DIR=./data-demo rồi chạy lại.');
  process.exit(1);
}

const STATUSES = [
  { id: 1, name: '未対応', color: '#ed8077' },
  { id: 2, name: '処理中', color: '#4488c5' },
  { id: 3, name: '処理済み', color: '#5eb5a6' },
  { id: 4, name: '完了', color: '#b0be3c' },
];
const PROJECTS = [
  { id: 101, key: 'DEMO_NET21', name: 'Net21 保守' },
  { id: 102, key: 'DEMO_CROSS', name: 'Cross 開発' },
  { id: 103, key: 'DEMO_UCHINA', name: 'Uchina サイト改修' },
  { id: 104, key: 'DEMO_ARCHIVE', name: 'Dự án im lặng' },
];
const PEOPLE = [null, { id: 1, name: 'Linh' }, { id: 2, name: 'Dung' }, { id: 3, name: 'Tanaka' }];
const SUMMARIES = [
  'SEO対策のためtitleとkeywordsとdescriptionを追加',
  'remove code and plugin for yahoo login',
  'Error Report house_space_tubo',
  'update library lightgallery',
  'Net21にご意見ご要望BOXを追加',
  'Quill 2に移行してください。(Net21)',
  'CSV export garbled emoji',
];

const now = Date.now();
const day = 86_400_000;
const iso = (offsetDays: number) => new Date(now + offsetDays * day).toISOString();
const date = (offsetDays: number) => iso(offsetDays).slice(0, 10);

inTransaction(db, () => {
  const syncedAt = iso(0);
  for (const project of PROJECTS) {
    db.prepare('INSERT OR REPLACE INTO projects (id, project_key, name, archived, synced_at) VALUES (?, ?, ?, 0, ?)').run(
      project.id,
      project.key,
      project.name,
      syncedAt,
    );
    for (const [index, status] of STATUSES.entries()) {
      db.prepare('INSERT OR REPLACE INTO statuses (id, project_id, name, color, display_order) VALUES (?, ?, ?, ?, ?)').run(
        status.id,
        project.id,
        status.name,
        status.color,
        index,
      );
    }
  }

  let seed = 7;
  const next = (max: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >>> 8) % max; // bit thấp của LCG có chu kỳ ngắn nên bỏ đi
  };

  let issueId = 1000;
  for (const project of PROJECTS.slice(0, 3)) {
    for (let n = 1; n <= 14; n++) {
      const status = STATUSES[next(4)];
      const person = PEOPLE[next(PEOPLE.length)];
      const dueOffset = next(3) === 0 ? null : next(20) - 8;
      db.prepare(
        `INSERT OR REPLACE INTO issues (id, issue_key, project_id, summary, description, status_id, status_name, issue_type, priority,
                                        assignee_id, assignee_name, due_date, created_at, updated_at, is_closed, synced_at)
         VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        issueId++,
        `${project.key.replace('DEMO_', '')}-${4500 + n}`,
        project.id,
        SUMMARIES[next(SUMMARIES.length)],
        status.id,
        status.name,
        ['タスク', 'バグ', '要望'][next(3)],
        ['高', '中', '低'][next(3)],
        person?.id ?? null,
        person?.name ?? null,
        dueOffset === null ? null : date(dueOffset),
        iso(-30 - next(30)),
        iso(-next(14)),
        status.id === 4 ? 1 : 0,
        syncedAt,
      );
    }
  }
});

setState('backlog_last_ok_at', new Date().toISOString());
setState('backlog_last_error', '');
console.log('Đã tạo dữ liệu demo trong', process.env.DATA_DIR || './data');
