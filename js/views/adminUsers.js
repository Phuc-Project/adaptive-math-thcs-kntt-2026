/**
 * Admin directory for learner and teacher accounts.
 * School and province are optional fields maintained by an administrator.
 */
(function (AM) {
  'use strict';

  const U = AM.util;
  const el = U.el;
  const ui = AM.ui;

  function view() {
    if (!AM.auth.isAdmin()) {
      return ui.page(
        { title: 'Tài khoản', activeRoute: '#/admin/users', actions: [ui.homeButton()] },
        ui.empty('🔒', 'Không có quyền truy cập', 'Trang này chỉ dành cho tài khoản quản trị.'),
      );
    }

    const container = el('div', {});
    const state = { loading: true, error: null, saving: '', rows: [], search: '', role: 'all' };
    const roleLabels = { student: 'Học sinh', teacher: 'Giáo viên', admin: 'Quản trị' };

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      if (!AM.fb.isReady()) {
        state.loading = false;
        state.error = AM.fb.initError() || 'Firebase chưa sẵn sàng.';
        return render();
      }
      try {
        const snap = await AM.sync.withTimeout(
          AM.fb.db().collection(AM.fb.PATHS.users).get(),
          15000,
          'Tải danh sách tài khoản',
        );
        state.rows = snap.docs.map(function (doc) {
          const d = doc.data() || {};
          return {
            uid: doc.id,
            email: d.email || '',
            displayName: d.displayName || '',
            role: Object.hasOwn(roleLabels, d.role) ? d.role : 'student',
            school: typeof d.schoolName === 'string' ? d.schoolName : '',
            province: typeof d.province === 'string' ? d.province : '',
            grade: d.grade || null,
            className: d.className || '',
            createdAt: U.toDate(d.createdAt),
            lastActiveAt: U.toDate(d.lastActiveAt) || U.toDate(d.lastLoginAt),
          };
        });
        state.loading = false;
      } catch (err) {
        state.loading = false;
        state.error = AM.fb.describeError(err);
      }
      render();
    }

    function visibleRows() {
      const q = state.search.trim().toLowerCase();
      return state.rows.filter(function (r) {
        if (state.role !== 'all' && r.role !== state.role) return false;
        if (!q) return true;
        return [r.email, r.displayName, r.school, r.province, r.className]
          .join(' ')
          .toLowerCase()
          .includes(q);
      }).sort(function (a, b) {
        return (a.displayName || a.email).localeCompare(b.displayName || b.email, 'vi');
      });
    }

    function summary() {
      const students = state.rows.filter((r) => r.role === 'student').length;
      const teachers = state.rows.filter((r) => r.role === 'teacher').length;
      const active = state.rows.filter(
        (r) => r.lastActiveAt && Date.now() - r.lastActiveAt.getTime() < 7 * 86400000,
      ).length;
      const located = state.rows.filter((r) => r.school || r.province).length;
      return el(
        'section',
        { class: 'grid-3' },
        ui.statTile(String(state.rows.length), 'Tổng tài khoản'),
        ui.statTile(String(students), 'Học sinh'),
        ui.statTile(String(teachers), 'Giáo viên'),
        ui.statTile(String(active), 'Hoạt động trong 7 ngày'),
        ui.statTile(String(located), 'Đã có trường/tỉnh'),
      );
    }

    async function saveOrigin(row, form) {
      if (state.saving) return;
      const values = new FormData(form);
      const school = String(values.get('schoolName') || '').trim();
      const province = String(values.get('province') || '').trim();
      state.saving = row.uid;
      state.error = null;
      render();
      try {
        await AM.fb.db().collection(AM.fb.PATHS.users).doc(row.uid).update({
          schoolName: school,
          province: province,
        });
        row.school = school;
        row.province = province;
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.saving = '';
      render();
    }

    function accountRow(r) {
      const schoolInput = el('input', {
        class: 'field', type: 'text', name: 'schoolName', maxlength: 120,
        placeholder: 'Trường', value: r.school, 'aria-label': 'Trường của ' + (r.email || r.displayName),
      });
      const provinceInput = el('input', {
        class: 'field', type: 'text', name: 'province', maxlength: 100,
        placeholder: 'Tỉnh/thành', value: r.province, 'aria-label': 'Tỉnh/thành của ' + (r.email || r.displayName),
      });
      const form = el(
        'form',
        {
          class: 'stack-xs',
          onsubmit: function (event) {
            event.preventDefault();
            void saveOrigin(r, form);
          },
        },
        el('div', { class: 'row', style: { flexWrap: 'wrap' } }, schoolInput, provinceInput),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'submit', disabled: Boolean(state.saving) },
          state.saving === r.uid ? 'Đang lưu…' : 'Lưu trường/tỉnh'),
      );
      const detail = [roleLabels[r.role], r.email || 'Chưa có email'];
      if (r.grade) detail.push('Lớp ' + r.grade);
      if (r.className) detail.push(r.className);
      detail.push('Tạo ' + (r.createdAt ? U.formatDateVN(r.createdAt.toISOString()) : 'chưa rõ ngày'));
      detail.push('Hoạt động ' + U.relativeTime(r.lastActiveAt));
      return el(
        'article',
        { class: 'card card-tight stack-sm' },
        el('div', { class: 'row' },
          el('span', { class: 'avatar-dot' }, (r.displayName || r.email || '?').trim().charAt(0).toUpperCase()),
          el('span', { class: 'grow' },
            el('strong', { class: 'title' }, r.displayName || (r.email ? r.email.split('@')[0] : 'Tài khoản')),
            el('span', { class: 'muted-sm', style: { display: 'block' } }, detail.join(' · '))),
          ui.pill(roleLabels[r.role], r.role === 'teacher' ? 'violet' : r.role === 'admin' ? 'amber' : 'sky')),
        form,
      );
    }

    function controls() {
      const search = el('input', {
        class: 'field', type: 'search', placeholder: 'Tìm tên, email, trường hoặc tỉnh…',
        value: state.search,
        oninput: function (event) { state.search = event.target.value; renderList(); },
      });
      const role = el('select', {
        class: 'field', style: { width: 'auto' },
        onchange: function (event) { state.role = event.target.value; renderList(); },
      },
        el('option', { value: 'all' }, 'Tất cả vai trò'),
        el('option', { value: 'student' }, 'Học sinh'),
        el('option', { value: 'teacher' }, 'Giáo viên'),
        el('option', { value: 'admin' }, 'Quản trị'),
      );
      role.value = state.role;
      return el('div', { class: 'card card-tight row', style: { flexWrap: 'wrap' } },
        el('span', { class: 'grow', style: { minWidth: '14rem' } }, search), role,
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: load }, U.icon('refresh'), 'Tải lại'));
    }

    function renderList() {
      const holder = U.qs('#admin-users-list', container);
      if (!holder) return render();
      const rows = visibleRows();
      U.mount(holder, rows.length
        ? el('div', { class: 'stack-sm' }, rows.map(accountRow))
        : ui.empty('🔍', 'Không tìm thấy tài khoản', 'Thử đổi từ khóa hoặc bộ lọc.'));
    }

    function render() {
      let body;
      if (state.loading) {
        body = el('div', { class: 'empty' }, el('p', { class: 'muted' }, 'Đang tải danh sách tài khoản…'));
      } else if (state.error && !state.rows.length) {
        body = ui.banner('error', el('strong', {}, 'Không tải được danh sách. '), state.error);
      } else {
        const rows = visibleRows();
        body = el('div', { class: 'stack-sm' },
          summary(),
          state.error ? ui.banner('error', state.error) : null,
          controls(),
          el('p', { class: 'muted-sm' }, 'Đếm hồ sơ trong Firestore; thông tin trường và tỉnh/thành do quản trị viên cập nhật.'),
          el('div', { id: 'admin-users-list' }, rows.length
            ? el('div', { class: 'stack-sm' }, rows.map(accountRow))
            : ui.empty('🔍', 'Không tìm thấy tài khoản', 'Thử đổi từ khóa hoặc bộ lọc.')));
      }
      U.mount(container, ui.page(
        { title: 'Tài khoản', activeRoute: '#/admin/users', actions: [ui.homeButton()] },
        el('section', {},
          el('h1', { class: 'page-title' }, 'Quản lý học sinh và giáo viên'),
          el('p', { class: 'page-sub' }, 'Thống kê tài khoản, tìm theo email và cập nhật trường/tỉnh thành cho từng người.')),
        body,
        ui.footerNote(),
      ));
    }

    render();
    void load();
    return container;
  }

  AM.views = AM.views || {};
  AM.views.adminUsers = view;
})(window.AM);
