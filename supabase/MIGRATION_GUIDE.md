# Hướng Dẫn Triển Khai Supabase & Vercel (OmniQuiz Azota Pro)

## 1. Chạy Database Migration trên Supabase Dashboard
1. Mở **Supabase Dashboard** → chọn Project của bạn → vào mục **SQL Editor**.
2. Nhấn **New query**, dán toàn bộ nội dung file [`supabase/schema.sql`](./schema.sql) và nhấn **Run**.
   - Script được thiết kế **idempotent** (chạy lại nhiều lần an toàn, tự bổ sung cột, trigger khóa `profiles`, khóa `submissions`, bảng `exam_sessions`, `proctor_logs`, `classes`, `class_students`, `homeworks`, `homework_submissions`, `question_bank` và 5 RPC `SECURITY DEFINER`).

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
