export function bindAuthModalEvents(): void {
  const authModal = document.getElementById('auth-modal');
  const authBtn = document.getElementById('btn-auth-toggle');
  const closeBtn = document.getElementById('btn-close-auth-modal');
  const tabLogin = document.getElementById('tab-btn-login');
  const tabRegister = document.getElementById('tab-btn-register');
  const loginForm = document.getElementById('auth-login-form') as HTMLFormElement | null;
  const registerForm = document.getElementById('auth-register-form') as HTMLFormElement | null;
  const alertBox = document.getElementById('auth-alert-box');

  const showAlert = (msg: string, isError = false) => {
    if (!alertBox) return;
    alertBox.style.display = 'block';
    alertBox.style.background = isError ? 'rgba(239, 68, 68, 0.15)' : 'rgba(16, 185, 129, 0.15)';
    alertBox.style.color = isError ? '#ef4444' : '#10b981';
    alertBox.textContent = msg;
  };

  authBtn?.addEventListener('click', () => {
    if (authModal) authModal.style.display = 'flex';
  });
  closeBtn?.addEventListener('click', () => {
    if (authModal) authModal.style.display = 'none';
  });

  tabLogin?.addEventListener('click', () => {
    tabLogin.classList.add('active');
    tabRegister?.classList.remove('active');
    if (loginForm) loginForm.style.display = 'block';
    if (registerForm) registerForm.style.display = 'none';
  });
  tabRegister?.addEventListener('click', () => {
    tabRegister.classList.add('active');
    tabLogin?.classList.remove('active');
    if (registerForm) registerForm.style.display = 'block';
    if (loginForm) loginForm.style.display = 'none';
  });

  loginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { supabaseSync } = await import('../shared/db/supabase');
    if (!supabaseSync.isConnected()) {
      showAlert('Chưa cấu hình VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Hệ thống đang chạy ở Chế độ Cục bộ (Offline-First).', true);
      return;
    }
    const email = (document.getElementById('login-email') as HTMLInputElement | null)?.value.trim() || '';
    const password = (document.getElementById('login-password') as HTMLInputElement | null)?.value || '';
    const res = await supabaseSync.signIn(email, password);
    if (res.error) {
      showAlert(res.error.message || 'Đăng nhập thất bại.', true);
    } else {
      showAlert('✅ Đăng nhập Supabase thành công!');
      setTimeout(() => {
        if (authModal) authModal.style.display = 'none';
      }, 700);
    }
  });

  registerForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { supabaseSync } = await import('../shared/db/supabase');
    if (!supabaseSync.isConnected()) {
      showAlert('Chưa cấu hình VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Hệ thống đang chạy ở Chế độ Cục bộ (Offline-First).', true);
      return;
    }
    const name = (document.getElementById('register-name') as HTMLInputElement | null)?.value.trim() || 'Học viên';
    const email = (document.getElementById('register-email') as HTMLInputElement | null)?.value.trim() || '';
    const password = (document.getElementById('register-password') as HTMLInputElement | null)?.value || '';
    const role = ((document.getElementById('register-role') as HTMLSelectElement | null)?.value || 'student') as 'student' | 'teacher';
    const res = await supabaseSync.signUp(email, password, name, role);
    if (res.error) {
      showAlert(res.error.message || 'Đăng ký thất bại.', true);
    } else {
      showAlert('✅ Đăng ký tài khoản thành công! Vui lòng kiểm tra email nếu cần xác nhận.');
    }
  });

  document.getElementById('btn-auth-logout')?.addEventListener('click', async () => {
    const { supabaseSync } = await import('../shared/db/supabase');
    await supabaseSync.signOut();
    if (authModal) authModal.style.display = 'none';
  });
}
