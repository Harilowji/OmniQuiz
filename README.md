# OmniQuiz FE

> **Công cụ web local-first siêu gọn, nhanh, chính xác cho sinh viên ĐH FPT** — tải lên file đề trắc nghiệm có sẵn đáp án (`.docx`, `.pdf`, `.txt`, `.csv`, `.tsv`, Quizlet) để tự động chuẩn hóa thành bài luyện tập cày source và thi thử chuẩn phong cách **FE / EOS Client**.

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-0ea5e9?style=flat-square&logo=vercel)](https://omni-quiz-fawn.vercel.app)
[![Version](https://img.shields.io/badge/Release-v3.1.1-0ea5e9?style=flat-square)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Vitest](https://img.shields.io/badge/Vitest-71%2F71%20Passing-22c55e?style=flat-square&logo=vitest&logoColor=white)](tests/unit/fe-v31-upgrades.test.ts)
[![PWA](https://img.shields.io/badge/PWA-Offline%20Ready-6366f1?style=flat-square)](vite.config.mts)
[![Dexie](https://img.shields.io/badge/Storage-Dexie%20IndexedDB-f59e0b?style=flat-square)](src/shared/db/dexie-db.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-94a3b8?style=flat-square)](LICENSE)

---

## Giao diện thực tế (Visual Showcase)

| Sảnh chính & Thư viện theo mã môn FPT | Trình rà soát đề, Lọc trùng & Thiếu đáp án |
| --- | --- |
| ![Sảnh chính OmniQuiz FE](docs/screenshots/fe-lobby-dark.png) | ![Smart Review Editor](docs/screenshots/fe-smart-review.png) |
| Kéo-thả **1 hoặc nhiều file cùng môn**, thanh **Mastery % (`Đã thuộc X/N`)**, nút **`Ôn N câu sai`**, menu **`Xuất ▾`** gọn 1 hàng (`.TXT` / Quizlet `.TSV` / `.JSON`) và sao lưu thư viện. | Đối chiếu 2 cột văn bản gốc, lọc `Thiếu đáp án` / `Trùng lặp` / `Chọn nhiều` / `Có code`, xóa toàn bộ câu trùng 1 chạm, cảnh báo khi lưu còn thiếu đáp án và Nhập nhanh `A–F`. |

| Phòng thi EOS Mode (1 câu/màn hình & Tô màu Code) | Chế độ Practice cày source (Check tức thì) |
| --- | --- |
| ![EOS Exam Mode](docs/screenshots/fe-eos-exam.png) | ![Practice Drill Mode](docs/screenshots/fe-practice-drill.png) |
| Thanh EOS gọn 1 hàng (`A-/A+`, `1 câu / Tất cả`), **tô màu cú pháp code chuẩn IDE** (`C/C++`, `Java`, `SQL`, `Python`, `JS/TS`) không cài thêm thư viện, Question Map 4 trạng thái. | Chọn đáp án báo đúng/sai ngay, hỗ trợ **inline code `` `...` ``** sắc nét, xem giải thích tức thì, gạch loại trừ phương án, nhấn `Enter`/`Space` sang câu. |

| Bảng điểm thang 10 PASS/FAIL & Làm lại câu sai | Giao diện Mobile Responsive (390px) |
| --- | --- |
| ![Results PASS FE](docs/screenshots/fe-results-review.png) | ![Mobile EOS View](docs/screenshots/fe-mobile.png) |
| Chấm chặt thang 10.00 chuẩn FE (`PASS ≥ 4.0`, mốc an toàn `≥ 5.0`), nút **Làm lại ngay các câu sai** mở phiên mới 1 chạm. | Không tràn ngang, nút chạm ≥ 40px, khối code cuộn ngang gọn, Question Map thu thành Drawer nổi. |

---

## Tính năng cốt lõi

### 1. Bộ Parse đề đa định dạng chuyên cho đề FE ĐH FPT
- **Định dạng hỗ trợ:** `.docx` (Word), `.pdf`, `.txt`, `.csv`, `.tsv`, `.json` và **Dán văn bản trực tiếp** (bao gồm export mặc định từ Quizlet phân tách bằng `Tab` hoặc `;`).
- **Hỗ trợ đầy đủ 2–6 phương án (`A–F`) & Chọn nhiều đáp án:** Nhận diện tự động `Choose 2 answers`, `Select three`, `Chọn 2 đáp án`, `Answer: A, C, E`, `Đáp án: B, D`, `=> A, C`, `a)`–`f)`.
- **Không gán bừa đáp án A:** Mọi câu chưa tìm thấy đáp án được đánh dấu `correctAnswer: []` kèm cảnh báo `missing_answer` để sinh viên sửa nhanh trong **Smart Review Editor** hoặc dùng **Nhập nhanh chuỗi đáp án** (`1A 2BD 3C 4AEF`).
- **DOCX XML sâu & PDF Studocu:** Tự nhận đáp án in đậm, gạch chân, tô màu, highlight vàng, công thức Word OMML sang KaTeX, ảnh nhúng `word/media/*`; tự lọc dòng header/footer rác kiểu Studocu (`Downloaded by...`, `lOMoARcPSD|...`, số trang).
- **Gộp nhiều file cùng môn & Lọc trùng thông minh:** Kéo-thả hoặc chọn nhiều file cùng lúc (VD: `PRF192_SP25.docx` + `PRF192_SU25.pdf`) để parse song song, tự gộp thành 1 bộ đề, phát hiện câu trùng lặp bất kể khác số thứ tự (`Câu 12:` vs `Q45.`) / khoảng trắng, ưu tiên giữ lại bản có đáp án & giải thích đầy đủ và xóa toàn bộ câu trùng chỉ với **1 chạm** trong Smart Review Editor.
- **Tô màu cú pháp Code chuẩn IDE (Zero-Dependency) & Công thức KaTeX:** Tự tách đoạn code `C/C++`, `Java`, `SQL`, `Python`, `JS/TS` (kể cả chưa bọc markdown ```` ``` ````) và tô màu `keyword`, `type`, `string`, `number`, `comment`, `preprocessor`, `sql-clause` an toàn tuyệt đối chống XSS, đạt chuẩn tương phản WCAG ≥ 4.5:1 ở cả 3 theme; hỗ trợ công thức toán `KaTeX`.

### 2. Rút đề ngẫu nhiên & Chia chặng cho ngân hàng 300+ câu
- **Toàn bộ câu hỏi:** Ôn hết toàn bộ file đề.
- **Rút ngẫu nhiên N câu:** Chọn nhanh `30`, `50`, `60` câu hoặc số bất kỳ để giả lập đề thi thật.
- **Chia chặng theo thứ tự gốc:** Cày cuốn chiếu câu `1–50`, `51–100`, `101–150` không bỏ sót câu nào.
- **Xáo trộn chuẩn xác:** Hỗ trợ xáo thứ tự câu hỏi và xáo thứ tự phương án `A–F` mà vẫn bảo toàn 100% đáp án đúng (kể cả câu chọn nhiều đáp án).

### 3. Phòng thi chuẩn EOS Client & Vòng lặp sửa câu sai
- **EOS Layout mặc định (1 câu/màn hình)** kèm nút chuyển nhanh sang xem danh sách tất cả câu.
- **Phím tắt mượt mà:** `1–6` hoặc `A–F` chọn đáp án, `←` / `→` chuyển câu, `F` cắm cờ (`Shift+F` với câu 6 đáp án), `Enter` sang câu tiếp (`Space` trong Practice), `?` mở bảng phím tắt.
- **Đồng hồ Wall-Clock Delta & Auto-Save 2s:** Chống trôi giờ khi chuyển tab, tự khôi phục bài thi sau khi F5 hoặc tắt nhầm trình duyệt.
- **Nộp bài chuẩn EOS:** Bắt buộc tick hộp xác nhận **`I want to finish the exam`** trước khi chốt điểm.
- **Thang điểm 10.00 chuẩn FE:** Chấm chặt câu chọn nhiều đáp án (thiếu hoặc dư 1 ý = 0 điểm), gắn nhãn rõ **`PASS FE (≥ 4.0)`** hoặc **`FAIL (< 4.0)`**, tạo thẳng phiên mới chỉ gồm **các câu sai** hoặc **các câu đã cắm cờ**.

### 4. Mastery % theo bộ đề, Sổ tay câu sai tự động & Sao lưu Local-First
- **Theo dõi độ thuộc bài (`Đã thuộc X/N câu`) & Sổ câu sai thông minh:** Tự động ghi nhận `correctStreak` và `wrongCount` theo từng câu hỏi của từng bộ đề; khi trả lời đúng **2 lần liên tiếp** một câu từng làm sai, hệ thống tự động gỡ khỏi sổ cần ôn và nâng chỉ số **Mastery %**.
- **Nút `Ôn N câu sai` 1 chạm trên từng thẻ đề:** Nhảy thẳng vào phiên luyện chỉ gồm các câu đang cần ôn lại mà không cần mở lại toàn bộ bộ đề.
- **100% Local-First, Sao lưu & Chia sẻ linh hoạt:** Toàn bộ thư viện đề, lịch sử điểm và tiến độ Mastery lưu cục bộ trong **IndexedDB (Dexie)**; hỗ trợ **Sao lưu thư viện (`.json`)**, **Khôi phục backup**, và xuất từng bộ đề đã chuẩn hóa sang **`.TXT`** hoặc **Quizlet `.TSV`** để chia sẻ nhanh cho bạn học.
- **3 Theme WCAG ≥ 4.5:1:** **Dark** (mặc định dịu mắt), **Light** (chuẩn EOS sáng), **Sepia** (đọc lâu không mỏi) — đồng bộ hoàn chỉnh cả màu cú pháp code.

---

## Hướng dẫn định dạng file đầu vào

Xem thêm chi tiết tại [question_banks/HUONG_DAN_SOAN_DE.txt](question_banks/HUONG_DAN_SOAN_DE.txt).

### Ví dụ file `.txt` (hỗ trợ code, KaTeX và chọn nhiều đáp án `A–F`)

````text
[TITLE]: PRF192 — Final Exam Review
[TIME]: 60

Question 1: What is the output of the following C code?
```c
#include <stdio.h>
int main() {
    int a = 7, b = 2;
    printf("%d %.1f", a / b, (float)a / b);
    return 0;
}
```
A. 3 3.0
*B. 3 3.5
C. 3.5 3.5
D. 4 3.5
Explanation: Phép chia nguyên 7 / 2 = 3, ép kiểu (float)a / b = 3.5.

Question 2: Which statements about C pointers are TRUE? (Choose 2 answers)
A. A pointer stores a memory address.
B. Dereferencing an uninitialized pointer returns 0.
C. The & operator retrieves the address of a variable.
D. void* can be dereferenced directly without casting.
E. Pointer arithmetic always adds 1 byte.
F. C does not support function pointers.
Answer: A, C
````

### Ví dụ Quizlet Export (`.tsv` hoặc dán trực tiếp)

```text
IP Address	A unique identifier assigned to a device on a network
Subnet Mask	Used to divide a network into smaller subnetworks
Router	A device that forwards data packets between networks
```

### Ví dụ Nhập nhanh chuỗi đáp án (Quick Key Import)

```text
1B 2AC 3D 4AEF 5C
```

---

## Kiến trúc tối giản

OmniQuiz FE chỉ giữ đúng **7 thư viện lõi** trong `dependencies`:

| Thư viện | Vai trò |
| --- | --- |
| `dexie` | Cơ sở dữ liệu IndexedDB local-first (thư viện đề, lịch sử điểm, auto-save, flashcard) |
| `dompurify` | Lọc XSS tuyệt đối trước khi render HTML câu hỏi, đáp án, giải thích |
| `jszip` | Đọc cấu trúc XML sâu trong file `.docx` (màu chữ, highlight, OMML, ảnh nhúng) |
| `mammoth` | Chuyển đổi văn bản Word `.docx` sang HTML cấu trúc |
| `pdfjs-dist` | Trích xuất text `.pdf` theo tọa độ X/Y và hỗ trợ bố cục 2 cột |
| `katex` | Render công thức Toán/Khoa học nhanh và hỗ trợ offline hoàn toàn |
| `lucide` | Biểu tượng UI nhẹ (tree-shakeable) |

### Cấu trúc thư mục

```text
├── css/                         # 6 stylesheet gọn (Dark/Light/Sepia, EOS, Studio)
├── docs/screenshots/            # 6 ảnh giao diện thực tế
├── public/assets/               # Icon & PWA assets
├── question_banks/              # Hướng dẫn soạn đề FE & PDF mẫu PRF192
├── src/
│   ├── app/                     # Entrypoint main.ts & Results Modal thang điểm 10
│   ├── features/
│   │   ├── analytics/           # Chấm điểm FE 10.00, lịch sử điểm & lọc câu sai
│   │   ├── editor/              # Question Studio & Quick Key Parser A–F
│   │   ├── exam-engine/         # FSM, Delta Timer, Subset/Range Slicing & Hotkeys
│   │   ├── lobby/               # Sảnh chính tối giản & Thư viện đề theo mã môn
│   │   ├── parser/              # Client gọi Web Worker & Smart Review Editor
│   │   ├── study-modes/         # EOS Exam View, Practice Drill & Flashcard SM-2
│   │   └── theme/               # Dark / Light / Sepia & Font Scale (A-/A+)
│   └── shared/                  # Types, Dexie DB, Sanitizer, KaTeX/Code Renderers, Fixtures FE
├── tests/                       # Bộ kiểm thử Vitest (Unit & End-to-End Integration)
└── workers/                     # Web Worker bóc tách DOCX / PDF / TXT / CSV / TSV
```

---

## Cài đặt, Chạy local & Deploy Vercel

Yêu cầu: **Node.js ≥ 18** (CI chạy trên Node 22).

```bash
# 1. Cài đặt dependencies
npm install

# 2. Chạy môi trường phát triển tại http://localhost:5173
npm run dev

# 3. Kiểm tra TypeScript strict & chạy toàn bộ test Vitest
npm run typecheck
npm run test

# 4. Build bản production (tạo thư mục dist/ kèm PWA Service Worker)
npm run build
```

### Deploy lên Vercel

Repo đã cấu hình sẵn [vercel.json](vercel.json) với `cleanUrls`, SPA fallback rewrite và security headers chuẩn. Chỉ cần kết nối repository với Vercel (Build Command: `npm run build`, Output Directory: `dist`).

---

## Giấy phép

Phát hành theo giấy phép [MIT](LICENSE).
