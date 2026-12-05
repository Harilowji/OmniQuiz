/**
 * src/features/classroom/class-roster-service.ts
 * Azota-style Class & Student Roster Management:
 * - CRUD classes & students (Supabase + localStorage fallback)
 * - Bulk import student list from .xlsx or .csv via ExcelJS (lazy-loaded)
 * - 3-status exam roster reconciliation: submitted / in_progress / not_started
 */

import { supabaseSync } from '../../shared/db/supabase';

export interface ClassRoom {
  id: string;
  teacherId?: string;
  name: string;
  academicYear: string;
  classCode: string;
  createdAt: string;
}

export interface ClassStudent {
  id: string;
  classId: string;
  fullName: string;
  studentCode?: string;
  linkedUserId?: string;
}

export type RosterExamStatus = 'submitted' | 'in_progress' | 'not_started';

export interface ClassStudentStatusRow {
  student: ClassStudent;
  status: RosterExamStatus;
  score?: number | null;
  tabSwitches: number;
  sessionId?: string;
}

const LOCAL_CLASSES_KEY = 'omniquiz_classes_v1';
const LOCAL_STUDENTS_KEY = 'omniquiz_class_students_v1';

export function parseCsvStudentRows(csvText: string): Array<{ fullName: string; studentCode?: string }> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const rows: Array<{ fullName: string; studentCode?: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i]!.split(/[,;\t]/).map((c) => c.replace(/^["']|["']$/g, '').trim());
    if (cols.length === 0) continue;

    // Skip header row
    const firstLower = (cols[0] || '').toLowerCase();
    const secondLower = (cols[1] || '').toLowerCase();
    if (
      i === 0 &&
      (firstLower.includes('tên') ||
        firstLower.includes('name') ||
        firstLower === 'stt' ||
        secondLower.includes('tên') ||
        secondLower.includes('name'))
    ) {
      continue;
    }

    // Support [STT, Họ tên, SBD] or [Họ tên, SBD] or [Họ tên]
    let fullName = '';
    let studentCode: string | undefined;

    if (/^\d+$/.test(cols[0] || '') && cols[1]) {
      fullName = cols[1];
      studentCode = cols[2] || undefined;
    } else {
      fullName = cols[0] || '';
      studentCode = cols[1] || undefined;
    }

    if (fullName.length >= 2) {
      rows.push({ fullName, studentCode });
    }
  }
  return rows;
}

export async function parseExcelStudentBuffer(
  buffer: ArrayBuffer
): Promise<Array<{ fullName: string; studentCode?: string }>> {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const rows: Array<{ fullName: string; studentCode?: string }> = [];
  let nameColIdx = 1;
  let codeColIdx = 2;
  let headerDetected = false;

  sheet.eachRow((row, rowNumber) => {
    const values: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      values[colNumber] = String(cell.value ?? '').trim();
    });

    if (rowNumber === 1) {
      const lowered = Array.from(values, (v) => (v || '').toLowerCase());
      const foundName = lowered.findIndex((v) => v.includes('tên') || v.includes('name'));
      const foundCode = lowered.findIndex(
        (v) => v.includes('sbd') || v.includes('mã') || v.includes('code')
      );
      if (foundName >= 1) {
        nameColIdx = foundName;
        headerDetected = true;
      }
      if (foundCode >= 1) {
        codeColIdx = foundCode;
        headerDetected = true;
      }
      if (headerDetected) return;
    }

    const rawName = (values[nameColIdx] || '').trim();
    const rawCode = (values[codeColIdx] || '').trim();
    if (rawName && rawName.length >= 2) {
      rows.push({
        fullName: rawName,
        studentCode: rawCode || undefined,
      });
    }
  });

  return rows;
}

export function reconcileClassRosterStatus(
  students: ClassStudent[],
  sessions: Array<{
    id: string;
    class_student_id?: string | null;
    candidate_name?: string | null;
    candidate_sbd?: string | null;
    status: string;
    tab_switches?: number;
  }>,
  submissions: Array<{
    session_id?: string | null;
    candidate_name?: string | null;
    candidate_sbd?: string | null;
    score?: number | null;
  }>
): ClassStudentStatusRow[] {
  return students.map((student) => {
    const matchSession = sessions.find(
      (s) =>
        (s.class_student_id && s.class_student_id === student.id) ||
        (student.studentCode &&
          s.candidate_sbd &&
          s.candidate_sbd.trim().toLowerCase() === student.studentCode.trim().toLowerCase()) ||
        (s.candidate_name &&
          s.candidate_name.trim().toLowerCase() === student.fullName.trim().toLowerCase())
    );

    const matchSub = submissions.find(
      (sub) =>
        (matchSession && sub.session_id === matchSession.id) ||
        (student.studentCode &&
          sub.candidate_sbd &&
          sub.candidate_sbd.trim().toLowerCase() === student.studentCode.trim().toLowerCase()) ||
        (sub.candidate_name &&
          sub.candidate_name.trim().toLowerCase() === student.fullName.trim().toLowerCase())
    );

    let status: RosterExamStatus = 'not_started';
    if (
      matchSub ||
      matchSession?.status === 'submitted' ||
      matchSession?.status === 'force_submitted'
    ) {
      status = 'submitted';
    } else if (matchSession?.status === 'in_progress') {
      status = 'in_progress';
    }

    return {
      student,
      status,
      score: matchSub?.score ?? null,
      tabSwitches: matchSession?.tab_switches ?? 0,
      sessionId: matchSession?.id,
    };
  });
}

export class ClassRosterService {
  private readLocalClasses(): ClassRoom[] {
    try {
      const raw = localStorage.getItem(LOCAL_CLASSES_KEY);
      return raw ? (JSON.parse(raw) as ClassRoom[]) : [];
    } catch {
      return [];
    }
  }

  private writeLocalClasses(classes: ClassRoom[]): void {
    try {
      localStorage.setItem(LOCAL_CLASSES_KEY, JSON.stringify(classes));
    } catch {}
  }

  private readLocalStudents(): ClassStudent[] {
    try {
      const raw = localStorage.getItem(LOCAL_STUDENTS_KEY);
      return raw ? (JSON.parse(raw) as ClassStudent[]) : [];
    } catch {
      return [];
    }
  }

  private writeLocalStudents(students: ClassStudent[]): void {
    try {
      localStorage.setItem(LOCAL_STUDENTS_KEY, JSON.stringify(students));
    } catch {}
  }

  public async createClass(name: string, academicYear: string = '2026-2027'): Promise<ClassRoom> {
    const classCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    const localObj: ClassRoom = {
      id: `cls_${Date.now()}`,
      name: name.trim(),
      academicYear,
      classCode,
      createdAt: new Date().toISOString(),
    };

    const client = supabaseSync.getClient();
    const session = await supabaseSync.getCurrentSession();
    if (client && session?.user?.id) {
      const { data, error } = await client
        .from('classes')
        .insert({
          teacher_id: session.user.id,
          name: localObj.name,
          academic_year: academicYear,
          class_code: classCode,
        })
        .select('*')
        .single();
      if (!error && data) {
        return {
          id: data.id,
          teacherId: data.teacher_id,
          name: data.name,
          academicYear: data.academic_year,
          classCode: data.class_code,
          createdAt: data.created_at,
        };
      }
    }

    const existing = this.readLocalClasses();
    this.writeLocalClasses([localObj, ...existing]);
    return localObj;
  }

  public async listClasses(): Promise<ClassRoom[]> {
    const client = supabaseSync.getClient();
    if (client) {
      const { data, error } = await client
        .from('classes')
        .select('*')
        .order('created_at', { ascending: false });
      if (!error && data) {
        return data.map((c) => ({
          id: c.id,
          teacherId: c.teacher_id,
          name: c.name,
          academicYear: c.academic_year,
          classCode: c.class_code,
          createdAt: c.created_at,
        }));
      }
    }
    return this.readLocalClasses();
  }

  public async importStudents(
    classId: string,
    students: Array<{ fullName: string; studentCode?: string }>
  ): Promise<ClassStudent[]> {
    const cleaned = students
      .filter((s) => s.fullName.trim().length > 0)
      .map((s, idx) => ({
        id: `stu_${Date.now()}_${idx}`,
        classId,
        fullName: s.fullName.trim(),
        studentCode: s.studentCode?.trim() || undefined,
      }));

    if (cleaned.length === 0) return [];

    const client = supabaseSync.getClient();
    if (client && !classId.startsWith('cls_')) {
      const { data, error } = await client
        .from('class_students')
        .insert(
          cleaned.map((s) => ({
            class_id: classId,
            full_name: s.fullName,
            student_code: s.studentCode ?? null,
          }))
        )
        .select('*');
      if (!error && data) {
        return data.map((r) => ({
          id: r.id,
          classId: r.class_id,
          fullName: r.full_name,
          studentCode: r.student_code ?? undefined,
          linkedUserId: r.linked_user_id ?? undefined,
        }));
      }
    }

    const all = this.readLocalStudents();
    this.writeLocalStudents([...all, ...cleaned]);
    return cleaned;
  }

  public async listStudents(classId: string): Promise<ClassStudent[]> {
    const client = supabaseSync.getClient();
    if (client && !classId.startsWith('cls_')) {
      const { data, error } = await client
        .from('class_students')
        .select('*')
        .eq('class_id', classId)
        .order('full_name', { ascending: true });
      if (!error && data) {
        return data.map((r) => ({
          id: r.id,
          classId: r.class_id,
          fullName: r.full_name,
          studentCode: r.student_code ?? undefined,
          linkedUserId: r.linked_user_id ?? undefined,
        }));
      }
    }
    return this.readLocalStudents().filter((s) => s.classId === classId);
  }
}

export const classRosterService = new ClassRosterService();
