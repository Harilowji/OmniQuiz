/**
 * src/features/classroom/azota-hub-modals.ts
 * Lazy-loaded UI modals for Azota Pro features:
 * 1. Class Roster Manager (.xlsx / .csv import + class codes)
 * 2. Essay Homework Hub & Canvas Grading launcher
 * 3. Question Bank & Matrix Exam Generator
 */

import type { Exam, QuestionType } from '../../shared/types';
import { escapeHtml } from '../../shared/security/sanitizer';
import { classRosterService, parseCsvStudentRows, parseExcelStudentBuffer, type ClassRoom } from './class-roster-service';
import { homeworkService, type HomeworkAssignment, type HomeworkSubmission } from '../homework/homework-service';
import { homeworkGradingCanvas } from '../homework/homework-grading-canvas';
import { generateMatrixExams, type BankQuestionItem, type CognitiveLevel } from '../bank/matrix-generator';

const BANK_STORAGE_KEY = 'omniquiz_question_bank_v1';

function ensureModal(id: string): HTMLDivElement {
  let modal = document.getElementById(id) as HTMLDivElement | null;
  if (!modal) {
    modal = document.createElement('div');
    modal.id = id;
    modal.className = 'modal-overlay';
    modal.style.zIndex = '99992';
    document.body.appendChild(modal);
  }
  return modal;
}

function getLocalBank(): BankQuestionItem[] {
  try {
    const raw = localStorage.getItem(BANK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BankQuestionItem[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return [
    {
      id: 'bank_sample_1',
      index: 1,
      type: 'multiple_choice',
      text: 'Đạo hàm của hàm số $y = x^3 - 3x$ là:',
      options: ['$3x^2 - 3$', '$3x^2 + 3$', '$x^2 - 3$', '$3x - 3$'],
      correctAnswer: [0],
      subject: 'Toán Học',
      chapter: 'Giải tích 12 - Chương 1',
      cognitiveLevel: 'NB',
      points: 0.25,
    },
    {
      id: 'bank_sample_2',
      index: 2,
      type: 'multiple_choice',
      text: 'Giá trị cực đại của hàm số $y = x^3 - 3x + 2$ là:',
      options: ['$4$', '$0$', '$2$', '$-2$'],
      correctAnswer: [0],
      subject: 'Toán Học',
      chapter: 'Giải tích 12 - Chương 1',
      cognitiveLevel: 'TH',
      points: 0.25,
    },
    {
      id: 'bank_sample_3',
      index: 3,
      type: 'true_false_group',
      text: 'Cho hàm số $f(x) = x^2 - 4x + 3$. Xét tính đúng sai:',
      options: [],
      correctAnswer: [],
      subItems: [
        { id: 'a', text: '$f(0) = 3$', isCorrect: true },
        { id: 'b', text: '$f\'(x) = 2x - 4$', isCorrect: true },
        { id: 'c', text: 'Hàm số đạt cực đại tại $x = 2$', isCorrect: false },
        { id: 'd', text: 'Giá trị nhỏ nhất trên $\\mathbb{R}$ là $-1$', isCorrect: true },
      ],
      subject: 'Toán Học',
      chapter: 'Giải tích 12 - Chương 1',
      cognitiveLevel: 'VD',
      points: 1.0,
    },
    {
      id: 'bank_sample_4',
      index: 4,
      type: 'short_answer',
      text: 'Tìm nghiệm dương của phương trình $x^2 - 9 = 0$:',
      options: [],
      correctAnswer: [],
      shortAnswerKey: '3',
      subject: 'Toán Học',
      chapter: 'Đại số 12',
      cognitiveLevel: 'NB',
      points: 0.5,
    },
  ];
}

function saveLocalBank(items: BankQuestionItem[]): void {
  try {
    localStorage.setItem(BANK_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export async function openClassRosterModal(): Promise<void> {
  const modal = ensureModal('azota-class-roster-modal');
  let classes: ClassRoom[] = [];
  try {
    classes = await classRosterService.listClasses();
  } catch {
    classes = [];
  }

  let selectedClassId = classes[0]?.id || '';

  const renderModal = async () => {
    const students = selectedClassId ? await classRosterService.listStudents(selectedClassId) : [];

    modal.innerHTML = `
      <div class="modal-content" style="width: 95vw; max-width: 820px; max-height: 88vh; display: flex; flex-direction: column; overflow: hidden;">
        <div class="setup-modal-header" style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 12px; border-bottom: 1px solid var(--card-border);">
          <div>
            <h3 style="margin: 0; color: var(--heading-color);">🏫 Quản Lý Lớp Học & Danh Sách Excel</h3>
            <p style="margin: 2px 0 0; font-size: 0.85rem; opacity: 0.78;">Tạo lớp, cấp mã lớp và nhập danh sách học sinh từ .xlsx / .csv</p>
          </div>
          <button type="button" class="btn-action btn-del" id="btn-close-class-modal" style="min-height: 44px; min-width: 44px;">✕</button>
        </div>

        <div style="flex: 1; overflow-y: auto; padding: 14px 2px; display: flex; flex-direction: column; gap: 14px;">
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <input type="text" id="input-new-class-name" class="custom-select" placeholder="Tên lớp mới (VD: 12A1 - Toán)..." style="flex: 1; min-width: 200px; min-height: 44px;">
            <button type="button" class="btn-action btn-primary" id="btn-create-class" style="min-height: 44px;">➕ Tạo lớp</button>
          </div>

          <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap;">
            <label style="font-weight: 700; font-size: 0.9rem;">Lớp đang chọn:</label>
            <select id="select-active-class" class="custom-select" style="flex: 1; min-width: 200px; min-height: 44px;">
              ${
                classes.length === 0
                  ? '<option value="">-- Chưa có lớp nào (Hãy tạo lớp mới) --</option>'
                  : classes
                      .map(
                        (c) =>
                          `<option value="${escapeHtml(c.id)}" ${c.id === selectedClassId ? 'selected' : ''}>${escapeHtml(c.name)} (Mã: ${escapeHtml(c.classCode)})</option>`
                      )
                      .join('')
              }
            </select>
            <label class="btn-action" style="min-height: 44px; display: inline-flex; align-items: center; cursor: pointer;">
              📥 Nhập Excel / CSV
              <input type="file" id="input-import-roster-file" accept=".xlsx,.csv,.txt" style="display: none;">
            </label>
          </div>

          <div style="border: 1px solid var(--card-border); border-radius: 12px; overflow: hidden;">
            <table class="proctor-table" style="width: 100%; border-collapse: collapse;">
              <thead>
                <tr>
                  <th style="padding: 10px 12px; background: var(--option-bg); color: var(--heading-color);">STT</th>
                  <th style="padding: 10px 12px; background: var(--option-bg); color: var(--heading-color);">Họ và tên</th>
                  <th style="padding: 10px 12px; background: var(--option-bg); color: var(--heading-color);">SBD / Mã HS</th>
                </tr>
              </thead>
              <tbody>
                ${
                  students.length === 0
                    ? '<tr><td colspan="3" style="padding: 20px; text-align: center; color: #94a3b8;">Chưa có học sinh trong lớp này. Hãy nhập file .xlsx hoặc .csv.</td></tr>'
                    : students
                        .map(
                          (st, idx) => `
                        <tr>
                          <td style="padding: 8px 12px; color: var(--text-color);">${idx + 1}</td>
                          <td style="padding: 8px 12px; color: var(--text-color); font-weight: 600;">${escapeHtml(st.fullName)}</td>
                          <td style="padding: 8px 12px; color: var(--text-color);">${escapeHtml(st.studentCode || '--')}</td>
                        </tr>`
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    modal.style.display = 'flex';

    modal.querySelector('#btn-close-class-modal')?.addEventListener('click', () => {
      modal.style.display = 'none';
    });

    modal.querySelector('#btn-create-class')?.addEventListener('click', async () => {
      const inp = modal.querySelector('#input-new-class-name') as HTMLInputElement | null;
      const name = inp?.value.trim() || '';
      if (!name) return;
      const created = await classRosterService.createClass(name);
      classes = await classRosterService.listClasses();
      selectedClassId = created.id;
      await renderModal();
    });

    modal.querySelector('#select-active-class')?.addEventListener('change', async (e) => {
      selectedClassId = (e.target as HTMLSelectElement).value;
      await renderModal();
    });

    modal.querySelector('#input-import-roster-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file || !selectedClassId) {
        if (!selectedClassId) alert('Vui lòng tạo hoặc chọn một lớp trước khi nhập danh sách.');
        return;
      }
      const rows = file.name.toLowerCase().endsWith('.xlsx')
        ? await parseExcelStudentBuffer(await file.arrayBuffer())
        : parseCsvStudentRows(await file.text());

      if (rows.length > 0) {
        await classRosterService.importStudents(selectedClassId, rows);
        await renderModal();
      } else {
        alert('Không tìm thấy dòng học sinh hợp lệ trong file.');
      }
    });
  };

  await renderModal();
}

export async function openHomeworkHubModal(): Promise<void> {
  const modal = ensureModal('azota-homework-hub-modal');

  const readLocal = <T>(key: string): T[] => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T[]) : [];
    } catch {
      return [];
    }
  };

  const renderHub = async () => {
    const homeworks = readLocal<HomeworkAssignment>('omniquiz_homeworks_v1');
    const activeHwId = homeworks[0]?.id || '';
    const allSubs = readLocal<HomeworkSubmission>('omniquiz_homework_subs_v1');
    const submissions = activeHwId ? allSubs.filter((s) => s.homeworkId === activeHwId) : allSubs;

    modal.innerHTML = `
      <div class="modal-content" style="width: 95vw; max-width: 820px; max-height: 88vh; display: flex; flex-direction: column; overflow: hidden;">
        <div class="setup-modal-header" style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 12px; border-bottom: 1px solid var(--card-border);">
          <div>
            <h3 style="margin: 0; color: var(--heading-color);">📝 Bài Tập Tự Luận & Chấm Bài Canvas</h3>
            <p style="margin: 2px 0 0; font-size: 0.85rem; opacity: 0.78;">Giao bài tập, nộp ảnh bài làm và chấm trực tiếp bằng bút đỏ trên ảnh</p>
          </div>
          <button type="button" class="btn-action btn-del" id="btn-close-hw-hub" style="min-height: 44px; min-width: 44px;">✕</button>
        </div>

        <div style="flex: 1; overflow-y: auto; padding: 14px 2px; display: flex; flex-direction: column; gap: 14px;">
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <input type="text" id="input-new-hw-title" class="custom-select" placeholder="Tên bài tập tự luận mới (VD: Tự luận Đạo hàm Tuần 4)..." style="flex: 1; min-width: 220px; min-height: 44px;">
            <button type="button" class="btn-action btn-primary" id="btn-create-hw" style="min-height: 44px;">➕ Giao bài tập</button>
            <button type="button" class="btn-action" id="btn-open-sample-canvas" style="min-height: 44px;">✍️ Mở Trình Chấm Canvas Mẫu</button>
          </div>

          <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px;">
            ${
              homeworks.length === 0
                ? '<div style="grid-column: 1 / -1; padding: 20px; text-align: center; border: 1px dashed var(--card-border); border-radius: 12px; color: #94a3b8;">Chưa có bài tập tự luận nào. Hãy tạo bài tập mới hoặc bấm "Mở Trình Chấm Canvas Mẫu".</div>'
                : homeworks
                    .map(
                      (hw) => `
                  <div style="padding: 12px; border: 1.5px solid var(--card-border); border-radius: 12px; background: var(--option-bg);">
                    <strong style="color: var(--heading-color); display: block;">${escapeHtml(hw.title)}</strong>
                    <span style="font-size: 0.8rem; opacity: 0.75;">Thang điểm: ${hw.maxScore}đ</span>
                  </div>`
                    )
                    .join('')
            }
          </div>

          ${
            submissions.length > 0
              ? `
            <div style="border-top: 1px solid var(--card-border); padding-top: 12px;">
              <strong style="display: block; margin-bottom: 8px;">Bài nộp cần chấm (${submissions.length}):</strong>
              <div style="display: flex; flex-direction: column; gap: 8px;">
                ${submissions
                  .map(
                    (s) => `
                  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; border: 1px solid var(--card-border); border-radius: 10px;">
                    <span><strong>${escapeHtml(s.studentName)}</strong> (${escapeHtml(s.status)})</span>
                    <button type="button" class="btn-action btn-primary btn-grade-sub" data-sub-id="${escapeHtml(s.id)}" style="min-height: 44px;">✍️ Chấm bài</button>
                  </div>`
                  )
                  .join('')}
              </div>
            </div>`
              : ''
          }
        </div>
      </div>
    `;

    modal.style.display = 'flex';

    modal.querySelector('#btn-close-hw-hub')?.addEventListener('click', () => {
      modal.style.display = 'none';
    });

    modal.querySelector('#btn-create-hw')?.addEventListener('click', async () => {
      const inp = modal.querySelector('#input-new-hw-title') as HTMLInputElement | null;
      const title = inp?.value.trim() || '';
      if (!title) return;
      await homeworkService.createHomework({ title, maxScore: 10 });
      await renderHub();
    });

    modal.querySelector('#btn-open-sample-canvas')?.addEventListener('click', async () => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 840;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 22px sans-serif';
        ctx.fillText('BÀI LÀM TỰ LUẬN MẪU (AZOTA CANVAS)', 40, 60);
        ctx.font = '18px sans-serif';
        ctx.fillText('Câu 1: Tính đạo hàm y = x^3 - 3x + 2', 40, 120);
        ctx.fillText("=> y' = 3x^2 - 3", 40, 160);
      }
      await homeworkGradingCanvas.openGradingModal({
        studentName: 'Nguyễn Minh Anh (Mẫu)',
        imageUrl: c.toDataURL('image/png'),
        maxScore: 10,
        onSave: async (res) => {
          alert(`Đã lưu điểm chấm: ${res.score}/10 (${res.blob.size} bytes)`);
        },
      });
    });

    modal.querySelectorAll<HTMLButtonElement>('.btn-grade-sub').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const subId = btn.dataset.subId;
        const sub = submissions.find((x) => x.id === subId);
        const imgUrl = sub?.imageUrls[0];
        if (!sub || !imgUrl) return;
        await homeworkGradingCanvas.openGradingModal({
          studentName: sub.studentName,
          imageUrl: imgUrl,
          maxScore: 10,
          onSave: async (res) => {
            await homeworkService.saveGradedSubmission({
              submissionId: sub.id,
              gradedBlob: res.blob,
              score: res.score,
              comment: res.comment,
            });
            await renderHub();
          },
        });
      });
    });
  };

  await renderHub();
}

export function openQuestionBankMatrixModal(onExamGenerated: (exam: Exam) => void): void {
  const modal = ensureModal('azota-bank-matrix-modal');

  const renderBank = () => {
    const bank = getLocalBank();

    modal.innerHTML = `
      <div class="modal-content" style="width: 95vw; max-width: 860px; max-height: 88vh; display: flex; flex-direction: column; overflow: hidden;">
        <div class="setup-modal-header" style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 12px; border-bottom: 1px solid var(--card-border);">
          <div>
            <h3 style="margin: 0; color: var(--heading-color);">🗂️ Ngân Hàng Câu Hỏi & Sinh Mã Đề Ma Trận</h3>
            <p style="margin: 2px 0 0; font-size: 0.85rem; opacity: 0.78;">Lọc câu hỏi theo Môn / Chương / Mức độ (NB, TH, VD, VDC) và sinh đề tự động</p>
          </div>
          <button type="button" class="btn-action btn-del" id="btn-close-bank-modal" style="min-height: 44px; min-width: 44px;">✕</button>
        </div>

        <div style="flex: 1; overflow-y: auto; padding: 14px 2px; display: flex; flex-direction: column; gap: 14px;">
          <div style="display: grid; grid-template-columns: 2fr 1fr 1fr auto; gap: 8px; align-items: center;">
            <input type="text" id="input-bank-q-text" class="custom-select" placeholder="Nội dung câu hỏi mới..." style="min-height: 44px;">
            <select id="select-bank-level" class="custom-select" style="min-height: 44px;">
              <option value="NB">Nhận biết (NB)</option>
              <option value="TH">Thông hiểu (TH)</option>
              <option value="VD">Vận dụng (VD)</option>
              <option value="VDC">Vận dụng cao (VDC)</option>
            </select>
            <select id="select-bank-type" class="custom-select" style="min-height: 44px;">
              <option value="multiple_choice">Trắc nghiệm</option>
              <option value="short_answer">Trả lời ngắn</option>
            </select>
            <button type="button" class="btn-action btn-primary" id="btn-add-bank-q" style="min-height: 44px;">➕ Thêm vào kho</button>
          </div>

          <div style="border: 1px solid var(--card-border); border-radius: 12px; max-height: 260px; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px;">
            ${bank
              .map(
                (item, idx) => `
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 12px; background: var(--option-bg); border-radius: 8px;">
                <div style="min-width: 0; flex: 1;">
                  <span style="font-weight: 700; color: var(--primary-color); margin-right: 6px;">[${escapeHtml(item.cognitiveLevel)}]</span>
                  <span style="font-size: 0.9rem;">${idx + 1}. ${escapeHtml(item.text)}</span>
                </div>
                <span style="font-size: 0.78rem; opacity: 0.75; white-space: nowrap;">${escapeHtml(item.subject)}</span>
              </div>`
              )
              .join('')}
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding-top: 8px; border-top: 1px solid var(--card-border);">
            <div style="display: flex; align-items: center; gap: 8px;">
              <label style="font-weight: 700; font-size: 0.9rem;">Số câu sinh đề:</label>
              <input type="number" id="input-matrix-count" class="custom-select" min="1" max="${bank.length}" value="${Math.min(4, bank.length)}" style="width: 80px; min-height: 44px;">
            </div>
            <button type="button" class="btn-action btn-primary" id="btn-generate-matrix-exam" style="min-height: 44px;">🚀 Sinh Đề Theo Ma Trận & Mở Thi</button>
          </div>
        </div>
      </div>
    `;

    modal.style.display = 'flex';

    modal.querySelector('#btn-close-bank-modal')?.addEventListener('click', () => {
      modal.style.display = 'none';
    });

    modal.querySelector('#btn-add-bank-q')?.addEventListener('click', () => {
      const text = (modal.querySelector('#input-bank-q-text') as HTMLInputElement | null)?.value.trim() || '';
      const level = ((modal.querySelector('#select-bank-level') as HTMLSelectElement | null)?.value || 'NB') as CognitiveLevel;
      const type = ((modal.querySelector('#select-bank-type') as HTMLSelectElement | null)?.value || 'multiple_choice') as QuestionType;
      if (!text) return;

      const updated = getLocalBank();
      updated.push({
        id: `bank_${Date.now()}`,
        index: updated.length + 1,
        type,
        text,
        options: type === 'multiple_choice' ? ['Đáp án A', 'Đáp án B', 'Đáp án C', 'Đáp án D'] : [],
        correctAnswer: type === 'multiple_choice' ? [0] : [],
        shortAnswerKey: type === 'short_answer' ? '1' : undefined,
        subject: 'Toán Học',
        chapter: 'Chung',
        cognitiveLevel: level,
        points: type === 'short_answer' ? 0.5 : 0.25,
      });
      saveLocalBank(updated);
      renderBank();
    });

    modal.querySelector('#btn-generate-matrix-exam')?.addEventListener('click', () => {
      const count = Math.max(1, parseInt((modal.querySelector('#input-matrix-count') as HTMLInputElement | null)?.value || '4', 10));
      const exams = generateMatrixExams(getLocalBank(), {
        baseTitle: 'Đề Sinh Từ Ma Trận Azota',
        subject: 'Tổng hợp',
        durationMinutes: 45,
        examCodes: ['101'],
        rules: [{ count }],
      });
      const generated = exams[0];
      if (generated) {
        modal.style.display = 'none';
        onExamGenerated(generated);
      }
    });
  };

  renderBank();
}
