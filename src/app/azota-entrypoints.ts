import type { Exam } from '../shared/types';

export function bindAzotaProEntrypoints(
  openExamSetupModal: (exam: Exam) => void,
  getRoomCode: () => string | undefined,
): void {
  const closeToolsIfOpen = () => {
    const tm = document.getElementById('tools-modal');
    if (tm) tm.style.display = 'none';
  };

  const openClasses = async () => {
    closeToolsIfOpen();
    const { openClassRosterModal } = await import('../features/classroom/azota-hub-modals');
    await openClassRosterModal();
  };

  const openHomework = async () => {
    closeToolsIfOpen();
    const { openHomeworkHubModal } = await import('../features/classroom/azota-hub-modals');
    await openHomeworkHubModal();
  };

  const openBank = async () => {
    closeToolsIfOpen();
    const { openQuestionBankMatrixModal } = await import('../features/classroom/azota-hub-modals');
    openQuestionBankMatrixModal((exam) => {
      openExamSetupModal(exam);
    });
  };

  const openProctor = async () => {
    closeToolsIfOpen();
    const { classroomManager } = await import('../features/classroom/classroom-manager');
    const pin = getRoomCode() || '101201';
    classroomManager.showTeacherDashboardModal(pin);
  };

  document.getElementById('btn-azota-classes')?.addEventListener('click', () => void openClasses());
  document.getElementById('btn-tools-azota-classes')?.addEventListener('click', () => void openClasses());

  document.getElementById('btn-azota-homework')?.addEventListener('click', () => void openHomework());
  document.getElementById('btn-tools-azota-homework')?.addEventListener('click', () => void openHomework());

  document.getElementById('btn-azota-bank')?.addEventListener('click', () => void openBank());
  document.getElementById('btn-tools-azota-bank')?.addEventListener('click', () => void openBank());

  document.getElementById('btn-azota-proctor')?.addEventListener('click', () => void openProctor());
  document.getElementById('btn-tools-azota-proctor')?.addEventListener('click', () => void openProctor());
}
