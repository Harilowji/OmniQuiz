# Hướng Dẫn Triển Khai Supabase & Vercel (OmniQuiz Azota Pro)

## 1. Chạy Database Migration trên Supabase Dashboard
1. Mở **Supabase Dashboard** → chọn Project của bạn → vào mục **SQL Editor**.
2. **Nếu cài mới hoàn toàn:** Nhấn **New query**, dán toàn bộ nội dung file [`supabase/schema.sql`](./schema.sql) và nhấn **Run**.
3. **Nếu nâng cấp từ DB live đã có sẵn:** Dán và chạy file [`supabase/migrations/20261214_server_scoring_and_rooms.sql`](./migrations/20261214_server_scoring_and_rooms.sql) (100% idempotent — bổ sung bảng `exam_attempts` + RLS khóa tự sửa điểm, RPC `submit_attempt`, bảng `room_sessions` + RLS xác thực Host, unique index cho `submissions(session_id)`, và giữ nguyên 100% tương thích với `submission_reviews`).
   - Lưu ý: Khi chưa kịp chạy SQL migration này, bản web live tự động fallback an toàn (không làm lỗi người dùng đang làm bài).

## 2. Kiểm Tra Storage Bucket (`homework-files`)
1. Vào mục **Storage** trên Supabase Dashboard.
2. Xác nhận bucket **`homework-files`** đã được tạo (chế độ Public Read + Authenticated Upload). Nếu chưa thấy, tạo mới bucket tên `homework-files` và bật Public.

## 3. Bật Realtime cho Giám Sát Live
1. Vào **Database → Replication** (hoặc **Realtime**).
2. Đảm bảo 2 bảng **`exam_sessions`** và **`proctor_logs`** được bật Realtime để Giáo viên theo dõi tiến độ và nhấn **Thu bài ngay** theo thời gian thực (F5 không mất dữ liệu).

## 4. Cấu Hình Biến Môi Trường Trên Vercel
1. Mở **Vercel Dashboard** → Project **OmniQuiz** → **Settings → Environment Variables**.
2. Thêm 2 biến:
   - `VITE_SUPABASE_URL` = URL Project Supabase của bạn
   - `VITE_SUPABASE_ANON_KEY` = Anon Public Key của bạn
3. Nhấn **Redeploy** để áp dụng bản build mới (entry bundle chỉ ~147 KB).
