# OmniQuiz Azota Pro Upgrade State

- Branch: `feat/azota-pro-upgrade`
- Baseline Repo: `D:\Project\01_My_GitHub_Repos\quiz_app`

## PHASE 1: Dọn nợ kỹ thuật, tối ưu bundle & vá bug hiển hiện
- [x] Dọn repo & chốt 1 Backend Supabase (`dist/` gitignore, xóa `js/`, gộp `assets/` -> `public/assets/`, xóa `server/`, `api/index.js`, `data/db.json`, sửa `vercel.json`)
- [x] Tối ưu Vite Bundle (`dist/assets/index-*.js` < 500 KB raw, lazy-load heavy modules, dynamic import `sample-banks.ts`) -> **141.39 KB**
- [x] Vá QR Code thật bằng `qrcode` (`src/shared/components/qr-renderer.ts`, `classroom-manager.ts`, `share-exam-link.ts`)
- [x] Vá AI Sensei (`ai-sensei-drawer.ts`: giữ ô nhập key, gọi thật `gemini-2.5-flash`, đồng bộ model ở toàn bộ app)
- [x] Vá XSS phía Giáo viên & Thống kê (`classroom-manager.ts`, `analytics-dashboard.ts`)
- [x] Gỡ bug đóng băng đồng hồ khi gian lận (`proctoring-service.ts`)
- [x] Sửa ánh xạ ảnh DOCX theo `word/_rels/document.xml.rels` + `<w:drawing>` (`workers/document-parser.worker.ts`)
- [x] Phase 1 Gate (`tsc`, `npm test`, `npm run build`, bundle < 500 KB, commit)

## PHASE 2: Bảo mật Supabase & Lõi phòng thi chuẩn Azota
- [x] Viết lại `supabase/schema.sql` (trigger khóa `profiles`, khóa `submissions`, nâng cấp `exams`/`questions`, bảng `exam_sessions`/`proctor_logs`, 5 RPC `SECURITY DEFINER`)
- [x] Tích hợp 5 RPC mới vào `src/shared/db/supabase.ts` + auto-save nháp + đồng bộ `deadline_at` Server
- [x] Tách Azota Official Exam Mode (tối giản, tắt mascot/`.webm`/boss/confetti) & Khu Tự Luyện; tách 2 tab chia sẻ link trong `share-exam-link.ts`
- [x] Phase 2 Gate (unit test trộn đề + giải mã + thang điểm GDPT 2018, `tsc`, `npm test`, `npm run build`, commit)

## PHASE 3: Quản lý lớp học, Giám sát Live bền vững & Chấm bài tự luận Canvas
- [x] Bảng `classes` & `class_students` + RLS + CRUD lớp & import `.xlsx`/`.csv` bằng `exceljs` trong `class-roster-service.ts`
- [x] Live Proctoring Dashboard bền vững (F5 khôi phục từ `exam_sessions`/`proctor_logs`, Realtime `postgres_changes`, nút Thu bài cưỡng bức `force_submit_session`)
- [x] Phân hệ Bài tập tự luận & Trình chấm ảnh Canvas (`homeworks`, `homework_submissions`, bucket `homework-files`, `homework-service.ts`, `homework-grading-canvas.ts`)
- [x] Phase 3 Gate (unit test Excel import, nén ảnh/trạng thái lớp, Undo/Redo/Rotate Canvas, `tsc`, `npm test`, `npm run build`, commit)

## PHASE 4: Hợp nhất Azota Exam Studio, Ngân hàng đề & Báo cáo giáo viên
- [x] Hợp nhất `question-studio.ts` & `smart-review-editor.ts` thành `src/features/editor/azota-exam-studio.ts` (3 dạng GDPT 2018, `points`, `chapter`, `cognitive_level`)
- [x] Ngân hàng câu hỏi (`question_bank`) & Sinh mã đề theo Ma trận (`src/features/bank/matrix-generator.ts`)
- [x] Báo cáo giáo viên Excel 3 sheet (`exceljs`), biểu đồ phổ điểm & câu sai nhiều nhất, xuất PDF chuẩn Unicode có dấu tiếng Việt
- [x] Tài liệu `supabase/MIGRATION_GUIDE.md`
- [x] Phase 4 Gate (`tsc`, `npm test`, `npm run build`, kiểm tra chunk size, commit)
