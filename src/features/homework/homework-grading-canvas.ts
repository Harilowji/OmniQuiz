/**
 * src/features/homework/homework-grading-canvas.ts
 * Azota-style Teacher Essay & Image Grading Canvas:
 * - Red pen freehand strokes (configurable thin/thick width)
 * - Quick ✓ (Correct) & ✗ (Wrong) stamps
 * - Text comment annotations directly on image
 * - 90-degree image rotation, Zoom/Pan, Undo/Redo stack, PNG export
 */

export type GradingTool = 'pen' | 'check' | 'cross' | 'text' | 'pan';

export interface PenStrokeItem {
  kind: 'stroke';
  points: Array<{ x: number; y: number }>;
  color: string;
  width: number;
}

export interface StampItem {
  kind: 'stamp';
  symbol: '✓' | '✗';
  x: number;
  y: number;
  color: string;
  size: number;
}

export interface TextAnnotationItem {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export type GradingAnnotation = PenStrokeItem | StampItem | TextAnnotationItem;

export class GradingCanvasController {
  private annotations: GradingAnnotation[] = [];
  private redoStack: GradingAnnotation[] = [];
  private rotationDeg: 0 | 90 | 180 | 270 = 0;
  private zoom: number = 1;
  private panX: number = 0;
  private panY: number = 0;

  public getAnnotations(): readonly GradingAnnotation[] {
    return this.annotations;
  }

  public getRotation(): 0 | 90 | 180 | 270 {
    return this.rotationDeg;
  }

  public getZoom(): number {
    return this.zoom;
  }

  public getPan(): { x: number; y: number } {
    return { x: this.panX, y: this.panY };
  }

  public addAnnotation(item: GradingAnnotation): void {
    this.annotations.push(item);
    this.redoStack = [];
  }

  public undo(): GradingAnnotation | undefined {
    const popped = this.annotations.pop();
    if (popped) {
      this.redoStack.push(popped);
    }
    return popped;
  }

  public redo(): GradingAnnotation | undefined {
    const restored = this.redoStack.pop();
    if (restored) {
      this.annotations.push(restored);
    }
    return restored;
  }

  public canUndo(): boolean {
    return this.annotations.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public rotate90(): 0 | 90 | 180 | 270 {
    const next = ((this.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270;
    this.rotationDeg = next;
    return next;
  }

  public setZoom(nextZoom: number): number {
    this.zoom = Math.min(3.5, Math.max(0.4, Number(nextZoom.toFixed(2))));
    return this.zoom;
  }

  public panBy(dx: number, dy: number): void {
    this.panX += dx;
    this.panY += dy;
  }

  public reset(): void {
    this.annotations = [];
    this.redoStack = [];
    this.rotationDeg = 0;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }
}

export class HomeworkGradingCanvasModal {
  private controller = new GradingCanvasController();
  private activeTool: GradingTool = 'pen';
  private penWidth: number = 4;
  private bgImage: HTMLImageElement | null = null;

  public async openGradingModal(opts: {
    imageUrl: string;
    studentName: string;
    maxScore?: number;
    onSave: (result: { blob: Blob; score: number; comment: string }) => Promise<void> | void;
  }): Promise<void> {
    this.controller.reset();
    let modal = document.getElementById('homework-grading-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'homework-grading-modal';
      modal.className = 'modal-overlay';
      modal.style.zIndex = '99997';
      document.body.appendChild(modal);
    }

    const maxScore = opts.maxScore ?? 10;
    modal.innerHTML = `
      <div class="modal-content" style="width: 96vw; max-width: 1120px; height: 92vh; display: flex; flex-direction: column; padding: 16px; background: #0f172a; border-radius: 16px; border: 1px solid rgba(56, 189, 248, 0.35);">
        <div style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 10px; border-bottom: 1px solid rgba(255,255,255,0.1); flex-wrap: wrap; gap: 8px;">
          <strong style="color: #f8fafc;">✍️ Chấm Bài Tự Luận: ${opts.studentName.replace(/[<>&"]/g, '')}</strong>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button type="button" class="btn-action btn-primary" data-tool="pen">✏️ Bút đỏ</button>
            <button type="button" class="btn-action" id="btn-hw-pen-size">Nét: 4px</button>
            <button type="button" class="btn-action" data-tool="check" style="color: #22c55e;">✓ Đúng</button>
            <button type="button" class="btn-action" data-tool="cross" style="color: #ef4444;">✗ Sai</button>
            <button type="button" class="btn-action" data-tool="text">💬 Chữ nhận xét</button>
            <button type="button" class="btn-action" data-tool="pan">✋ Kéo</button>
            <button type="button" class="btn-action" id="btn-hw-rotate">↻ Xoay 90°</button>
            <button type="button" class="btn-action" id="btn-hw-zoom-in">🔍+</button>
            <button type="button" class="btn-action" id="btn-hw-zoom-out">🔍-</button>
            <button type="button" class="btn-action" id="btn-hw-undo">↩ Undo</button>
            <button type="button" class="btn-action" id="btn-hw-redo">↪ Redo</button>
            <button type="button" class="btn-action btn-del" id="btn-hw-close">✕</button>
          </div>
        </div>

        <div style="flex: 1; overflow: auto; display: flex; align-items: center; justify-content: center; background: #020617; margin: 10px 0; border-radius: 12px; position: relative;">
          <canvas id="hw-grading-canvas" style="touch-action: none; cursor: crosshair; max-width: 100%;"></canvas>
        </div>

        <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.1);">
          <label style="color: #cbd5e1; font-size: 0.9rem;">Điểm (/${maxScore}):
            <input type="number" id="hw-score-input" min="0" max="${maxScore}" step="0.25" value="${maxScore}" class="custom-select" style="width: 90px; margin-left: 6px;">
          </label>
          <input type="text" id="hw-comment-input" placeholder="Nhập lời nhận xét tổng quan..." class="custom-select" style="flex: 1; min-width: 220px;">
          <button type="button" id="btn-hw-save-grade" class="btn-action btn-primary">💾 Lưu & Trả Điểm</button>
        </div>
      </div>
    `;
    modal.style.display = 'flex';

    const canvas = modal.querySelector('#hw-grading-canvas') as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = opts.imageUrl;
    await new Promise<void>((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => resolve();
    });
    this.bgImage = img;

    const redraw = () => {
      if (!ctx || !this.bgImage) return;
      const rot = this.controller.getRotation();
      const baseW = this.bgImage.naturalWidth || 900;
      const baseH = this.bgImage.naturalHeight || 1200;
      const swap = rot === 90 || rot === 270;
      canvas.width = swap ? baseH : baseW;
      canvas.height = swap ? baseW : baseH;

      ctx.save();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const pan = this.controller.getPan();
      const zoom = this.controller.getZoom();
      ctx.translate(canvas.width / 2 + pan.x, canvas.height / 2 + pan.y);
      ctx.scale(zoom, zoom);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.drawImage(this.bgImage, -baseW / 2, -baseH / 2, baseW, baseH);
      ctx.restore();

      // Draw annotations
      for (const item of this.controller.getAnnotations()) {
        if (item.kind === 'stroke' && item.points.length > 0) {
          ctx.save();
          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.width;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(item.points[0]!.x, item.points[0]!.y);
          for (let i = 1; i < item.points.length; i++) {
            ctx.lineTo(item.points[i]!.x, item.points[i]!.y);
          }
          ctx.stroke();
          ctx.restore();
        } else if (item.kind === 'stamp') {
          ctx.save();
          ctx.fillStyle = item.color;
          ctx.font = `bold ${item.size}px sans-serif`;
          ctx.fillText(item.symbol, item.x, item.y);
          ctx.restore();
        } else if (item.kind === 'text') {
          ctx.save();
          ctx.fillStyle = item.color;
          ctx.font = `bold ${item.fontSize}px sans-serif`;
          ctx.fillText(item.text, item.x, item.y);
          ctx.restore();
        }
      }
    };

    redraw();

    let drawing = false;
    let currentStroke: PenStrokeItem | null = null;
    let lastPan: { x: number; y: number } | null = null;

    const toCanvasCoords = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(1, rect.width);
      const scaleY = canvas.height / Math.max(1, rect.height);
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
    };

    canvas.addEventListener('pointerdown', (e) => {
      const pt = toCanvasCoords(e);
      if (this.activeTool === 'pan') {
        lastPan = { x: e.clientX, y: e.clientY };
        return;
      }
      if (this.activeTool === 'check' || this.activeTool === 'cross') {
        this.controller.addAnnotation({
          kind: 'stamp',
          symbol: this.activeTool === 'check' ? '✓' : '✗',
          x: pt.x,
          y: pt.y,
          color: this.activeTool === 'check' ? '#16a34a' : '#dc2626',
          size: 42,
        });
        redraw();
        return;
      }
      if (this.activeTool === 'text') {
        const note = prompt('Nhập nhận xét tại vị trí này:');
        if (note && note.trim()) {
          this.controller.addAnnotation({
            kind: 'text',
            x: pt.x,
            y: pt.y,
            text: note.trim(),
            color: '#dc2626',
            fontSize: 24,
          });
          redraw();
        }
        return;
      }
      drawing = true;
      currentStroke = { kind: 'stroke', points: [pt], color: '#ef4444', width: this.penWidth };
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.activeTool === 'pan' && lastPan) {
        this.controller.panBy(e.clientX - lastPan.x, e.clientY - lastPan.y);
        lastPan = { x: e.clientX, y: e.clientY };
        redraw();
        return;
      }
      if (!drawing || !currentStroke) return;
      currentStroke.points.push(toCanvasCoords(e));
      this.controller.addAnnotation(currentStroke);
      redraw();
      this.controller.undo();
    });

    const finishStroke = () => {
      lastPan = null;
      if (drawing && currentStroke) {
        this.controller.addAnnotation(currentStroke);
        currentStroke = null;
        drawing = false;
        redraw();
      }
    };
    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);

    modal.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTool = (btn.dataset.tool as GradingTool) || 'pen';
        modal!.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.classList.remove('btn-primary'));
        btn.classList.add('btn-primary');
      });
    });

    modal.querySelector('#btn-hw-pen-size')?.addEventListener('click', (e) => {
      this.penWidth = this.penWidth === 4 ? 8 : this.penWidth === 8 ? 2 : 4;
      (e.currentTarget as HTMLButtonElement).textContent = `Nét: ${this.penWidth}px`;
    });

    modal.querySelector('#btn-hw-rotate')?.addEventListener('click', () => {
      this.controller.rotate90();
      redraw();
    });
    modal.querySelector('#btn-hw-zoom-in')?.addEventListener('click', () => {
      this.controller.setZoom(this.controller.getZoom() + 0.2);
      redraw();
    });
    modal.querySelector('#btn-hw-zoom-out')?.addEventListener('click', () => {
      this.controller.setZoom(this.controller.getZoom() - 0.2);
      redraw();
    });
    modal.querySelector('#btn-hw-undo')?.addEventListener('click', () => {
      this.controller.undo();
      redraw();
    });
    modal.querySelector('#btn-hw-redo')?.addEventListener('click', () => {
      this.controller.redo();
      redraw();
    });
    modal.querySelector('#btn-hw-close')?.addEventListener('click', () => {
      if (modal) modal.style.display = 'none';
    });

    modal.querySelector('#btn-hw-save-grade')?.addEventListener('click', async () => {
      const scoreVal = parseFloat((modal!.querySelector('#hw-score-input') as HTMLInputElement).value || '0');
      const commentVal = (modal!.querySelector('#hw-comment-input') as HTMLInputElement).value.trim();
      const blob = await new Promise<Blob>((resolve) => {
        canvas.toBlob((b) => resolve(b || new Blob()), 'image/png');
      });
      await opts.onSave({ blob, score: scoreVal, comment: commentVal });
      if (modal) modal.style.display = 'none';
    });
  }
}

export const homeworkGradingCanvas = new HomeworkGradingCanvasModal();
