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

## PHASE 5 (SECURITY AUDIT + AZOTA PRO UI/UX REDESIGN)
- [x] Phần 1: Vá bảo mật & logic `supabase/schema.sql` (`search_path = public, extensions`, `handle_new_user`, `security_invoker`, `REVOKE` internal RPCs, `submission_reviews` + `get_submission_detail`, `log_proctor_event`, `start_exam` private check, `homework_submissions` & Storage RLS, `supabase_realtime`, `option_order`/`decoded_user_answer`, `fk_exams_class_id`) + đồng bộ `src/shared/db/supabase.ts` (`tsc` 0 errors, `125/125` tests, `vite build` 148.28 KB)
- [x] Đợt 2.1: Design System (`css/themes.css` WCAG AA tokens), tách gọn `css/components.css` -> `css/exam-mode.css`, `css/classroom.css`, `css/studio.css`, `css/homework.css`, nâng cấp `exam-view.ts` (Official Exam Mode chuẩn Azota, GDPT 2018 3 dạng đề, KaTeX, mobile palette drawer) (`tsc` 0 errors, `125/125` tests, `index-*.js` 153.03 KB)
- [x] Đợt 2.2: Nâng cấp Sảnh chính & Cổng vào thi (`lobby-view.ts`: tách rõ Phòng Thi & Lớp Học Azota vs Góc Tự Luyện, luồng PIN/lớp/QR 1-2 chạm trên mobile) (`tsc` 0 errors, `125/125` tests, `index-*.js` 154.39 KB)
- [x] Đợt 2.3: Nâng cấp Quản lý Lớp học & Live Proctoring Dashboard (`classroom-manager.ts`: 3 trạng thái Đã nộp/Đang làm/Chưa thi, viền cảnh báo vi phạm + nút Thu bài ngay, nút Xuất Excel) (`tsc` 0 errors, `125/125` tests, `index-*.js` 154.39 KB)
- [x] Đợt 2.4: Nâng cấp `azota-exam-studio.ts` & `homework-grading-canvas.ts` (Split-view đề gốc + KaTeX preview, thanh công cụ chấm bài nổi rõ hỗ trợ chuột & chạm) (`tsc` 0 errors, `125/125` tests, `index-*.js` 154.39 KB)
- [x] **E2E Browser QA & Final Release Gate:** Playwright E2E PASS trên Desktop (`1440x900`) & Mobile (`390x844`), `tsc` 0 errors, `125/125` Vitest tests PASS, `dist/assets/index-*.js` `154.50 kB`, đã gộp về `main` và `git push`.
