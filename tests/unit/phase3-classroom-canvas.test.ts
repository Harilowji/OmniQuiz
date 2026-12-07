/**
 * tests/unit/phase3-classroom-canvas.test.ts
 * Verifies Phase 3: ExcelJS/CSV roster import, 3-status class reconciliation,
 * and GradingCanvasController Undo/Redo/Rotate/Zoom state machine.
 */

import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import {
  parseCsvStudentRows,
  parseExcelStudentBuffer,
  reconcileClassRosterStatus,
} from '../../src/features/classroom/class-roster-service';
import { GradingCanvasController } from '../../src/features/homework/homework-grading-canvas';

describe('Phase 3: Classroom Roster & Homework Grading Canvas', () => {
  it('parses CSV student roster accurately', () => {
    const csv = [
      'STT,Họ và tên,SBD',
      '1,Nguyễn Văn An,SBD001',
      '2,Trần Thị Bình,SBD002',
    ].join('\n');

    const rows = parseCsvStudentRows(csv);
    expect(rows).toEqual([
      { fullName: 'Nguyễn Văn An', studentCode: 'SBD001' },
      { fullName: 'Trần Thị Bình', studentCode: 'SBD002' },
    ]);
  });

  it('parses real .xlsx Excel student roster via ExcelJS', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('12A1');
    sheet.addRow(['Họ và tên', 'Mã HS']);
    sheet.addRow(['Lê Minh Khang', 'HS101']);
    sheet.addRow(['Phạm Ngọc Linh', 'HS102']);
    const buf = await wb.xlsx.writeBuffer();

    const rows = await parseExcelStudentBuffer(buf as ArrayBuffer);
    expect(rows).toEqual([
      { fullName: 'Lê Minh Khang', studentCode: 'HS101' },
      { fullName: 'Phạm Ngọc Linh', studentCode: 'HS102' },
    ]);
  });

  it('reconciles 3 class roster statuses: submitted, in_progress, not_started', () => {
    const students = [
      { id: 'st1', classId: 'c1', fullName: 'Nguyễn Văn An', studentCode: '001' },
      { id: 'st2', classId: 'c1', fullName: 'Trần Thị Bình', studentCode: '002' },
      { id: 'st3', classId: 'c1', fullName: 'Lê Văn Cường', studentCode: '003' },
    ];
    const sessions = [
      { id: 's1', class_student_id: 'st1', status: 'submitted', tab_switches: 0 },
      { id: 's2', class_student_id: 'st2', status: 'in_progress', tab_switches: 2 },
    ];
    const submissions = [{ session_id: 's1', score: 9.25 }];

    const rows = reconcileClassRosterStatus(students, sessions, submissions);
    expect(rows[0]!.status).toBe('submitted');
    expect(rows[0]!.score).toBe(9.25);
    expect(rows[1]!.status).toBe('in_progress');
    expect(rows[1]!.tabSwitches).toBe(2);
    expect(rows[2]!.status).toBe('not_started');
  });

  it('supports Undo, Redo, Rotate 90deg, and Zoom clamping on GradingCanvasController', () => {
    const ctrl = new GradingCanvasController();
    expect(ctrl.canUndo()).toBe(false);
    expect(ctrl.getRotation()).toBe(0);

    ctrl.addAnnotation({
      kind: 'stroke',
      points: [{ x: 10, y: 10 }, { x: 50, y: 50 }],
      color: '#ef4444',
      width: 4,
    });
    ctrl.addAnnotation({
      kind: 'stamp',
      symbol: '✓',
      x: 100,
      y: 100,
      color: '#16a34a',
      size: 42,
    });

    expect(ctrl.getAnnotations()).toHaveLength(2);
    expect(ctrl.canUndo()).toBe(true);

    ctrl.undo();
    expect(ctrl.getAnnotations()).toHaveLength(1);
    expect(ctrl.canRedo()).toBe(true);

    ctrl.redo();
    expect(ctrl.getAnnotations()).toHaveLength(2);
    expect(ctrl.canRedo()).toBe(false);

    expect(ctrl.rotate90()).toBe(90);
    expect(ctrl.rotate90()).toBe(180);
    expect(ctrl.rotate90()).toBe(270);
    expect(ctrl.rotate90()).toBe(0);

    expect(ctrl.setZoom(10)).toBe(3.5);
    expect(ctrl.setZoom(0.1)).toBe(0.4);
  });
});
