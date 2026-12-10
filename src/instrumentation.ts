// Next gọi hàm này một lần khi server khởi động. Làm nóng cache các truy vấn nặng
// (tổng quan, cần chú ý, hoạt động) và kiểm tra lại mỗi phút, để trang mở ra không phải chờ tính toán.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const warm = async () => {
    try {
      const queries = await import('./lib/queries');
      const activity = await import('./lib/activity');
      queries.listPeople(queries.listAttention(false));
      queries.listProjectStats();
      activity.collectEvents();
    } catch {
      // DB chưa sẵn sàng (lần chạy đầu): lần sau thử lại
    }
  };
  setTimeout(warm, 2_000);
  setInterval(warm, 60_000).unref();
}
