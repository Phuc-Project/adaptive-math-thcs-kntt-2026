/**
 * Student's class screen — join with a code, then ask the teacher for help.
 *
 * A student belongs to at most one class. Joining is the only thing they can
 * do to a class: there is no roster here, because seeing who else is in the
 * class is not something this app needs and firestore.rules does not grant it.
 *
 * The code is confirmed before joining ("Lớp 8A1 — cô Hoa. Vào lớp?") rather
 * than joined on submit. A mistyped code that happens to exist would otherwise
 * silently drop a student into a stranger's class.
 */
(function (AM) {
  'use strict';

  const U = AM.util;
  const el = U.el;
  const ui = AM.ui;
  const room = AM.classroom;

  /** Firestore retries reads for a very long time; fail visibly instead. */
  const READ_TIMEOUT_MS = 15000;

  function view() {
    const container = el('div', {});

    const state = {
      loading: true,
      error: null,
      notice: null,
      cls: null, // the class this student is in
      membership: null, // own roster row: holds any help exchange
      codeInput: '',
      found: null, // a class looked up but not yet joined
      roster: [], // danh sách lớp theo sổ điểm của lớp vừa tìm (có thể rỗng)
      rosterNo: '', // STT em chọn: '' = chưa chọn, '0' = không có tên trong danh sách
      busy: false,
      helpText: '',
    };

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      try {
        state.cls = await AM.sync.withTimeout(room.myClass(), READ_TIMEOUT_MS, 'Tải lớp học');
        state.membership = state.cls
          ? await AM.sync.withTimeout(room.myMembership(), READ_TIMEOUT_MS, 'Tải lớp học')
          : null;
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.loading = false;
      render();
      startWatch();
    }

    // --- realtime: câu trả lời của giáo viên hiện ngay, không cần tải lại ---
    let unwatch = null;
    function startWatch() {
      if (unwatch) unwatch();
      unwatch = null;
      if (!state.cls) return;
      unwatch = room.watchMyMembership(function (m) {
        if (!m) return; // bị xoá khỏi lớp: lần tải sau myClass() sẽ tự gỡ mã lớp
        const before = JSON.stringify(state.membership && state.membership.help);
        state.membership = m;
        // Không vẽ lại khi đang gõ câu hỏi, trừ khi có thay đổi thật.
        if (JSON.stringify(m.help) !== before && !state.busy) render();
      });
    }

    // --- joining ------------------------------------------------------------

    async function lookup() {
      const code = room.normaliseCode(state.codeInput);
      if (code.length !== room.CODE_LENGTH) {
        state.error = 'Mã lớp gồm ' + room.CODE_LENGTH + ' ký tự.';
        state.found = null;
        return render();
      }

      state.busy = true;
      state.error = null;
      render();
      try {
        state.found = await room.findClass(code);
        state.roster = [];
        state.rosterNo = '';
        if (!state.found) {
          state.error = 'Không tìm thấy lớp với mã này. Kiểm tra lại với giáo viên.';
        } else {
          // Không có danh sách (lớp tự tạo) hoặc đọc lỗi: vẫn cho vào lớp bình thường.
          try {
            state.roster = await room.getRoster(state.found.code);
          } catch (err) {
            state.roster = [];
          }
          const guess = room.guessRosterNo(state.roster, AM.auth.displayName());
          state.rosterNo = guess ? String(guess) : '';
        }
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.busy = false;
      render();
    }

    async function confirmJoin() {
      if (!state.found) return; // the code was edited after the lookup
      if (state.roster.length && state.rosterNo === '') {
        state.error = 'Em hãy chọn đúng họ tên của mình trong danh sách lớp.';
        return render();
      }
      state.busy = true;
      state.error = null;
      render();
      try {
        const no = Number(state.rosterNo) || null;
        const picked = no ? state.roster.find((r) => r.no === no) : null;
        const joined = await room.joinClass(state.found.code, no, picked ? picked.name : null);
        state.cls = joined;
        state.membership = await room.myMembership();
        state.found = null;
        state.codeInput = '';
        state.notice = 'Bạn đã vào lớp ' + joined.name + '.';
        startWatch();
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.busy = false;
      render();
    }

    async function leave() {
      const ok = window.confirm(
        'Rời khỏi lớp ' +
          state.cls.name +
          '?\n\nDữ liệu học tập của bạn không bị ảnh hưởng. Bạn có thể vào lại bằng mã lớp.',
      );
      if (!ok) return;

      state.busy = true;
      render();
      try {
        await room.leaveClass();
        state.cls = null;
        state.membership = null;
        state.notice = 'Bạn đã rời lớp.';
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.busy = false;
      render();
    }

    // --- help ---------------------------------------------------------------

    async function askForHelp() {
      if (!state.helpText.trim()) {
        state.error = 'Bạn chưa nhập nội dung cần hỗ trợ.';
        return render();
      }
      state.busy = true;
      state.error = null;
      render();
      try {
        await room.requestHelp(state.helpText);
        state.helpText = '';
        state.membership = await room.myMembership();
        state.notice = 'Đã gửi yêu cầu tới giáo viên.';
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.busy = false;
      render();
    }

    async function dismissHelp() {
      state.busy = true;
      render();
      try {
        await room.clearHelp();
        state.membership = await room.myMembership();
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.busy = false;
      render();
    }

    // --- pieces -------------------------------------------------------------

    function joinCard() {
      const input = el('input', {
        class: 'field code-field',
        type: 'text',
        placeholder: 'VD: K7M2QX',
        maxlength: 10,
        autocapitalize: 'characters',
        spellcheck: 'false',
        value: state.codeInput,
        disabled: state.busy,
        oninput: function (e) {
          state.codeInput = e.target.value;
          // A previous lookup no longer describes what is in the box. Drop the
          // confirm panel directly instead of re-rendering, which would
          // rebuild this input and steal the caret mid-typing.
          if (state.found) {
            state.found = null;
            const panel = container.querySelector('.join-confirm');
            if (panel) panel.remove();
          }
        },
        onkeydown: function (e) {
          if (e.key === 'Enter' && !state.busy) lookup();
        },
      });

      return ui.sectionCard(
        [U.icon('login'), 'Vào lớp của giáo viên'],
        'Nhập mã lớp giáo viên đưa cho bạn.',
        el(
          'div',
          { class: 'row' },
          el('span', { class: 'grow', style: { minWidth: '12rem' } }, input),
          el(
            'button',
            { class: 'btn btn-primary', disabled: state.busy, onclick: lookup },
            state.busy ? U.icon('autorenew', 'spin') : U.icon('search'),
            'Tìm lớp',
          ),
        ),
        state.found
          ? el(
              'div',
              { class: 'join-confirm' },
              el(
                'div',
                { class: 'grow' },
                el('strong', {}, state.found.name),
                el('span', { class: 'muted-sm', style: { display: 'block' } },
                  'Giáo viên: ' + state.found.teacherName),
                rosterPicker(),
              ),
              el(
                'button',
                { class: 'btn btn-lime', disabled: state.busy, onclick: confirmJoin },
                'Vào lớp này',
              ),
            )
          : null,
      );
    }

    /** Học sinh chọn tên mình trong sổ điểm để giáo viên biết em đã vào app. */
    function rosterPicker() {
      if (!state.roster.length) return null;
      const select = el(
        'select',
        {
          class: 'field',
          id: 'roster-pick',
          'aria-label': 'Chọn họ tên của em',
          disabled: state.busy,
          onchange: function (e) {
            state.rosterNo = e.target.value;
          },
        },
        el('option', { value: '' }, '— Chọn họ tên của em —'),
        state.roster.map((r) => el('option', { value: String(r.no) }, r.no + '. ' + r.name)),
        el('option', { value: '0' }, 'Em không thấy tên mình trong danh sách'),
      );
      select.value = state.rosterNo;
      return el(
        'label',
        { class: 'stack-sm', style: { display: 'block', marginTop: '0.6rem' } },
        el('span', { class: 'muted-sm' }, 'Em là ai trong danh sách lớp (' + state.roster.length + ' học sinh)?'),
        select,
      );
    }

    function myClassCard() {
      return el(
        'section',
        { class: 'card card-dark class-code-card' },
        el(
          'div',
          {},
          el('div', { class: 'next-step-label' }, 'Lớp của bạn'),
          el('h2', { class: 'page-title', style: { color: '#fff' } }, state.cls.name),
          el(
            'p',
            { style: { color: 'rgba(238,244,240,0.86)' } },
            'Giáo viên: ' + state.cls.teacherName + ' · Mã lớp: ' + state.cls.code,
          ),
        ),
        el(
          'button',
          { class: 'btn btn-ghost btn-on-dark', disabled: state.busy, onclick: leave },
          'Rời lớp',
        ),
      );
    }

    function helpCard() {
      const help = state.membership && state.membership.help;
      const pending = help && help.status === 'pending';
      const answered = help && help.status === 'answered';

      if (pending) {
        return ui.sectionCard(
          'Câu hỏi gửi thầy cô',
          'Thầy cô thấy câu hỏi này ngay trên trang lớp. Câu trả lời sẽ hiện ở đây.',
          el(
            'div',
            { class: 'help-note is-waiting' },
            ui.pill('Đang chờ thầy cô trả lời', 'amber'),
            el('p', { class: 'help-message' }, help.message),
          ),
          el(
            'div',
            { class: 'row' },
            el(
              'button',
              { class: 'btn btn-ghost btn-sm', disabled: state.busy, onclick: dismissHelp },
              'Huỷ yêu cầu',
            ),
          ),
        );
      }

      if (answered) {
        return ui.sectionCard(
          [U.icon('mark_email_read'), 'Giáo viên đã trả lời'],
          null,
          el(
            'div',
            { class: 'help-note' },
            el('p', { class: 'help-message' }, el('strong', {}, 'Bạn hỏi: '), help.message),
            el('p', { class: 'help-answer' }, el('strong', {}, 'Trả lời: '), help.reply),
          ),
          el(
            'div',
            { class: 'row' },
            el(
              'button',
              { class: 'btn btn-ghost btn-sm', disabled: state.busy, onclick: dismissHelp },
              'Đã hiểu, xoá',
            ),
          ),
        );
      }

      const box = el('textarea', {
        class: 'field',
        rows: 3,
        placeholder: 'Ví dụ: Em chưa hiểu cách phân tích đa thức thành nhân tử…',
        value: state.helpText,
        disabled: state.busy,
        oninput: function (e) {
          state.helpText = e.target.value;
        },
      });

      return ui.sectionCard(
        [U.icon('help'), 'Cần giáo viên hỗ trợ?'],
        'Mô tả ngắn phần bạn đang vướng.',
        box,
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            { class: 'btn btn-primary', disabled: state.busy, onclick: askForHelp },
            state.busy ? U.icon('autorenew', 'spin') : U.icon('send'),
            'Gửi cho giáo viên',
          ),
        ),
      );
    }

    function render() {
      let body;

      if (state.loading) {
        body = el(
          'div',
          { class: 'empty' },
          el(
            'span',
            { class: 'material-symbols-outlined spin', style: { fontSize: '2.5rem' } },
            'autorenew',
          ),
          el('p', { class: 'muted' }, 'Đang tải…'),
        );
      } else {
        body = el(
          'div',
          { class: 'stack-sm' },
          state.error ? ui.banner('error', state.error) : null,
          state.notice ? ui.banner('info', state.notice) : null,
          state.cls
            ? el('div', { class: 'stack-sm' }, myClassCard(), helpCard())
            : el(
                'div',
                { class: 'stack-sm' },
                joinCard(),
                ui.empty(
                  '🏫',
                  'Bạn chưa vào lớp nào',
                  'Vào lớp để giáo viên theo dõi tiến độ và hỗ trợ khi bạn cần. ' +
                    'Không bắt buộc — bạn vẫn học bình thường nếu chưa có lớp.',
                ),
              ),
        );
      }

      U.mount(
        container,
        ui.page(
          {
            title: 'Lớp học',
            activeRoute: '#/classroom',
            actions: [
              el(
                'button',
                { class: 'icon-btn', title: 'Tải lại', onclick: load },
                U.icon('refresh'),
              ),
            ],
          },
          el(
            'section',
            {},
            el('h1', { class: 'page-title' }, 'Lớp học'),
            el('p', { class: 'page-sub' }, 'Tham gia lớp của giáo viên bằng mã lớp.'),
          ),
          body,
          ui.footerNote(),
        ),
      );
    }

    render();
    void load();
    return {
      node: container,
      cleanup: function () {
        if (unwatch) unwatch();
        unwatch = null;
      },
    };
  }

  AM.views = AM.views || {};
  AM.views.classroom = view;
})(window.AM);
