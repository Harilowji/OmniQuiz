/**
 * src/features/homework/homework-service.ts
 * Azota Essay / Homework Assignment & Student Image Compression Upload Service
 */

import { supabaseSync } from '../../shared/db/supabase';

export interface HomeworkAssignment {
  id: string;
  teacherId?: string;
  classId?: string;
  title: string;
  description?: string;
  attachmentUrl?: string;
  dueAt?: string;
  maxScore: number;
  createdAt: string;
}

export interface HomeworkSubmission {
  id: string;
  homeworkId: string;
  studentId?: string;
  classStudentId?: string;
  studentName: string;
  imageUrls: string[];
  gradedImageUrls: string[];
  score?: number;
  teacherComment?: string;
  status: 'submitted' | 'graded' | 'returned';
  submittedAt: string;
  gradedAt?: string;
}

/**
 * Client-side image compression before uploading to Supabase Storage (`homework-files`):
 * Resizes to maxWidth (default 1600px) and encodes WebP/JPEG (quality 0.82).
 */
export async function compressHomeworkImage(
  file: Blob,
  maxWidth: number = 1600,
  quality: number = 0.82
): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;

  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();

  const tryEncode = (mime: string) =>
    new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    });

  const webp = await tryEncode('image/webp');
  if (webp && webp.size > 0) return webp;
  const jpeg = await tryEncode('image/jpeg');
  return jpeg && jpeg.size > 0 ? jpeg : file;
}

export class HomeworkService {
  private readonly localHwKey = 'omniquiz_homeworks_v1';
  private readonly localSubKey = 'omniquiz_homework_subs_v1';

  public async uploadFileToBucket(file: Blob, path: string): Promise<string | null> {
    const client = supabaseSync.getClient();
    if (!client) return null;

    const { error } = await client.storage.from('homework-files').upload(path, file, {
      upsert: true,
      contentType: file.type || 'image/webp',
    });
    if (error) return null;

    const { data } = client.storage.from('homework-files').getPublicUrl(path);
    return data?.publicUrl || null;
  }

  public async createHomework(input: {
    title: string;
    description?: string;
    classId?: string;
    dueAt?: string;
    maxScore?: number;
    attachmentFile?: File;
  }): Promise<HomeworkAssignment> {
    let attachmentUrl: string | undefined;
    if (input.attachmentFile) {
      const safeName = input.attachmentFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const uploaded = await this.uploadFileToBucket(
        input.attachmentFile,
        `attachments/${Date.now()}_${safeName}`
      );
      if (uploaded) attachmentUrl = uploaded;
    }

    const hw: HomeworkAssignment = {
      id: `hw_${Date.now()}`,
      classId: input.classId,
      title: input.title.trim(),
      description: input.description?.trim(),
      attachmentUrl,
      dueAt: input.dueAt,
      maxScore: input.maxScore ?? 10,
      createdAt: new Date().toISOString(),
    };

    const client = supabaseSync.getClient();
    const session = await supabaseSync.getCurrentSession();
    if (client && session?.user?.id) {
      const { data, error } = await client
        .from('homeworks')
        .insert({
          teacher_id: session.user.id,
          class_id: input.classId || null,
          title: hw.title,
          description: hw.description || null,
          attachment_url: attachmentUrl || null,
          due_at: input.dueAt || null,
          max_score: hw.maxScore,
        })
        .select('*')
        .single();
      if (!error && data) {
        return {
          id: data.id,
          teacherId: data.teacher_id,
          classId: data.class_id ?? undefined,
          title: data.title,
          description: data.description ?? undefined,
          attachmentUrl: data.attachment_url ?? undefined,
          dueAt: data.due_at ?? undefined,
          maxScore: Number(data.max_score ?? 10),
          createdAt: data.created_at,
        };
      }
    }

    const existing = this.listLocalHomeworks();
    try {
      localStorage.setItem(this.localHwKey, JSON.stringify([hw, ...existing]));
    } catch {}
    return hw;
  }

  public listLocalHomeworks(): HomeworkAssignment[] {
    try {
      const raw = localStorage.getItem(this.localHwKey);
      return raw ? (JSON.parse(raw) as HomeworkAssignment[]) : [];
    } catch {
      return [];
    }
  }

  public async submitHomeworkImages(input: {
    homeworkId: string;
    studentName: string;
    classStudentId?: string;
    files: File[];
  }): Promise<HomeworkSubmission> {
    const urls: string[] = [];
    for (let i = 0; i < input.files.length; i++) {
      const rawFile = input.files[i]!;
      const compressed = await compressHomeworkImage(rawFile);
      const uploaded = await this.uploadFileToBucket(
        compressed,
        `submissions/${input.homeworkId}/${Date.now()}_${i}.webp`
      );
      if (uploaded) {
        urls.push(uploaded);
      } else {
        urls.push(URL.createObjectURL(compressed));
      }
    }

    const submission: HomeworkSubmission = {
      id: `hwsub_${Date.now()}`,
      homeworkId: input.homeworkId,
      classStudentId: input.classStudentId,
      studentName: input.studentName.trim(),
      imageUrls: urls,
      gradedImageUrls: [],
      status: 'submitted',
      submittedAt: new Date().toISOString(),
    };

    const client = supabaseSync.getClient();
    const session = await supabaseSync.getCurrentSession();
    if (client && !input.homeworkId.startsWith('hw_')) {
      const { data, error } = await client
        .from('homework_submissions')
        .insert({
          homework_id: input.homeworkId,
          student_id: session?.user?.id ?? null,
          class_student_id: input.classStudentId ?? null,
          student_name: submission.studentName,
          image_urls: urls,
          status: 'submitted',
        })
        .select('*')
        .single();
      if (!error && data) {
        return {
          id: data.id,
          homeworkId: data.homework_id,
          studentId: data.student_id ?? undefined,
          classStudentId: data.class_student_id ?? undefined,
          studentName: data.student_name,
          imageUrls: (data.image_urls as string[]) || urls,
          gradedImageUrls: (data.graded_image_urls as string[]) || [],
          status: data.status,
          submittedAt: data.submitted_at,
        };
      }
    }

    try {
      const raw = localStorage.getItem(this.localSubKey);
      const list = raw ? (JSON.parse(raw) as HomeworkSubmission[]) : [];
      localStorage.setItem(this.localSubKey, JSON.stringify([submission, ...list]));
    } catch {}

    return submission;
  }

  public async saveGradedSubmission(input: {
    submissionId: string;
    gradedBlob: Blob;
    score: number;
    comment: string;
  }): Promise<{ gradedUrl: string | null }> {
    const gradedUrl = await this.uploadFileToBucket(
      input.gradedBlob,
      `graded/${input.submissionId}_${Date.now()}.png`
    );

    const client = supabaseSync.getClient();
    if (client && !input.submissionId.startsWith('hwsub_')) {
      await client
        .from('homework_submissions')
        .update({
          graded_image_urls: gradedUrl ? [gradedUrl] : [],
          score: input.score,
          teacher_comment: input.comment,
          status: 'graded',
          graded_at: new Date().toISOString(),
        })
        .eq('id', input.submissionId);
    }

    return { gradedUrl };
  }
}

export const homeworkService = new HomeworkService();
