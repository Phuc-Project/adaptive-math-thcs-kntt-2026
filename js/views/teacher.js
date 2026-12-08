/**
 * Teacher workspace — classes, and the roster inside one.
 *
 * Two screens behind one route, chosen by the `class` query parameter:
 *
 *   #/teacher              every class this account owns
 *   #/teacher?class=CODE   one class: roster, progress, help requests
 *
 * Everything shown here is the progress *summary* each student mirrors onto
 * their own roster row (see core/classroom.js). No teacher screen reads a
 * student's raw answers, and firestore.rules does not grant the access that
 * would make it possible.
 */
(function (AM) {
  'use strict';

  const U = AM.util;
  const el = U.el;
  const ui = AM.ui;
  const C = AM.const;
  const room = AM.classroom;

  /** Firestore retries reads for a very long time; fail visibly instead. */
  const READ_TIMEOUT_MS = 15000;

  // ===========================================================================
  // Class list
  // ===========================================================================

  function classListScreen(container) {
    const state = { loading: true, error: null, classes: [], creating: false, newName: '', stats: {} };

    /** Mỗi lớp: bao nhiêu em trong sổ điểm đã vào app. Lỗi từng lớp không chặn cả trang. */
    async function loadStats() {
      await Promise.all(
        state.classes.map(async function (cls) {
          try {
            const [roster, members] = await Promise.all([
              cls.rosterSize ? room.getRoster(cls.code) : Promise.resolve([]),
              room.listMembers(cls.code),
            ]);
            const m = room.matchRoster(roster, members);
            state.stats[cls.code] = { joined: m.joined, total: m.total, members: members.length };
          } catch (err) {
            state.stats[cls.code] = null;
          }
        }),
      );
      render();
    }

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      try {
        state.classes = await AM.sync.withTimeout(
          room.listMyClasses(),
          READ_TIMEOUT_MS,
          'Tải danh sách lớp',
        );
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.loading = false;
      render();
      if (!state.error) void loadStats();
    }

    async function create() {
      if (!state.newName.trim()) {
        state.error = 'Bạn chưa đặt tên lớp.';
        return render();
      }
      state.creating = true;
      state.error = null;
      render();
      try {
        const created = await room.createClass(state.newName);
        state.newName = '';
        state.classes = [created].concat(state.classes);
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      state.creating = false;
      render();
    }

    function createCard() {
      const input = el('input', {
        class: 'field',
        type: 'text',
        placeholder: 'Ví dụ: Toán 7A1',
        value: state.newName,
        disabled: state.creating,
        oninput: function (e) {
          state.newName = e.target.value;
        },
        onkeydown: function (e) {
          if (e.key === 'Enter' && !state.creating) create();
        },
      });

      return ui.sectionCard(
        [U.icon('add_circle'), 'Tạo lớp mới'],
        'Học sinh vào lớp bằng mã lớp mà hệ thống sinh ra.',
        el(
          'div',
          { class: 'row' },
          el('span', { class: 'grow', style: { minWidth: '14rem' } }, input),
          el(
            'button',
            { class: 'btn btn-primary', disabled: state.creating, onclick: create },
            state.creating ? U.icon('autorenew', 'spin') : U.icon('add'),
            state.creating ? 'Đang tạo…' : 'Tạo lớp',
          ),
        ),
      );
    }

    function classRow(cls) {
      return el(
        'a',
        { class: 'list-row class-row', href: '#/teacher?class=' + encodeURIComponent(cls.code) },
        el(
          'span',
          { class: 'grow' },
          el('span', { class: 'title', style: { display: 'block' } }, cls.name),
          el('span', { class: 'muted-sm' }, classMeta(cls)),
        ),
        el('span', { class: 'class-code' }, cls.code),
        U.icon('chevron_right'),
      );
    }

    function classMeta(cls) {
      const st = state.stats[cls.code];
      const parts = [];
      if (cls.grade) parts.push(C.GRADE_LABELS[cls.grade]);
      if (st && st.total) parts.push(st.joined + '/' + st.total + ' em đã vào app');
      else if (st) parts.push(st.members + ' học sinh đã vào lớp');
      else if (cls.rosterSize) parts.push('Sĩ số ' + cls.rosterSize);
      if (!parts.length) parts.push('Tạo ' + U.relativeTime(cls.createdAt, 'vừa xong'));
      return parts.join(' · ');
    }

    /** Tổng các lớp: giáo viên thấy ngay bao nhiêu học sinh đã dùng app. */
    function totalsStrip() {
      const stats = state.classes.map((c) => state.stats[c.code]).filter(Boolean);
      if (!stats.length) return null;
      const total = stats.reduce((n, s) => n + s.total, 0);
      const joined = stats.reduce((n, s) => n + s.joined, 0);
      const members = stats.reduce((n, s) => n + s.members, 0);
      const tiles = [ui.statTile(String(state.classes.length), 'lớp')];
      if (total) {
        tiles.push(ui.statTile(String(total), 'học sinh theo sổ điểm'));
        tiles.push(ui.statTile(joined + '/' + total, 'em đã vào app'));
      }
      tiles.push(ui.statTile(String(members), 'tài khoản trong các lớp'));
      return ui.statStrip(tiles, tiles.length);
    }

    function render() {
      let body;

      if (state.loading) {
        body = loadingBlock('Đang tải danh sách lớp…');
      } else {
        body = el(
          'div',
          { class: 'stack-sm' },
          state.error ? ui.banner('error', state.error) : null,
          totalsStrip(),
          createCard(),
          state.classes.length === 0
            ? ui.empty(
                '🏫',
                'Bạn chưa có lớp nào',
                'Tạo lớp đầu tiên ở trên, rồi đưa mã lớp cho học sinh.',
              )
            : ui.sectionCard(
                [U.icon('groups'), 'Lớp của bạn (' + state.classes.length + ')'],
                null,
                el('div', { class: 'list' }, state.classes.map(classRow)),
              ),
        );
      }

      U.mount(
        container,
        ui.page(
          { title: 'Lớp học', activeRoute: '#/teacher', actions: [refreshButton(load)] },
          el(
            'section',
            {},
            el('h1', { class: 'page-title' }, 'Lớp của tôi'),
            el('p', { class: 'page-sub' }, 'Tạo lớp, chia sẻ mã và theo dõi tiến độ học sinh.'),
          ),
          body,
          ui.footerNote(),
        ),
      );
    }

    render();
    void load();
  }

  // ===========================================================================
  // One class
  // ===========================================================================

  function classDetailScreen(container, code) {
    let active = true;
    const state = {
      loading: true,
      error: null,
      cls: null,
      members: [],
      roster: [],
      rosterFilter: 'all', // all | joined | missing
      importText: '',
      importGrade: null,
      importBusy: false,
      importError: null,
      sortBy: 'name',
      replyFor: null, // uid whose reply box is open
      replyQuestion: null,
      replyText: '',
      replyBusy: false,
    };

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      try {
        state.cls = await AM.sync.withTimeout(room.findClass(code), READ_TIMEOUT_MS, 'Tải lớp');
        if (!state.cls) {
          state.error = 'Không tìm thấy lớp này. Có thể lớp đã bị xoá.';
        } else if (state.cls.teacherId !== AM.auth.currentUser().uid) {
          state.cls = null;
          state.error = 'Lớp này không thuộc tài khoản của bạn.';
        } else {
          const [members, roster] = await Promise.all([
            AM.sync.withTimeout(room.listMembers(code), READ_TIMEOUT_MS, 'Tải danh sách học sinh'),
            // Lớp chưa nhập sổ điểm (hoặc đọc lỗi) vẫn hiện bình thường.
            AM.sync.withTimeout(room.getRoster(code), READ_TIMEOUT_MS, 'Tải danh sách lớp').catch(() => []),
          ]);
          state.members = members;
          state.roster = roster;
        }
      } catch (err) {
        state.error = AM.fb.describeError(err);
      }
      if (!active) return;
      state.loading = false;
      render();
      startWatch();
    }

    // Realtime: tiến độ và câu hỏi mới của học sinh hiện ngay trên màn hình.
    let unwatch = null;
    function startWatch() {
      if (unwatch) unwatch();
      unwatch = null;
      if (!active || !state.cls) return;
      unwatch = room.watchMembers(code, function (members) {
        if (JSON.stringify(members) === JSON.stringify(state.members)) return;
        state.members = members;
        // Đang gõ phản hồi thì không vẽ lại (mất chữ); lần vẽ sau sẽ cập nhật.
        if (state.replyFor === null && !state.loading) render();
      });
    }

    function sortedMembers() {
      const sorters = {
        name: (a, b) =>
          (a.displayName || a.email).localeCompare(b.displayName || b.email, 'vi'),
        lastActive: (a, b) =>
          (b.lastActiveAt ? b.lastActiveAt.getTime() : 0) -
          (a.lastActiveAt ? a.lastActiveAt.getTime() : 0),
        mastered: (a, b) => b.masteredTopics - a.masteredTopics,
        xp: (a, b) => b.xp - a.xp,
        // Whoever is stuck should be easiest to find, so this one leads with
        // open help requests rather than with the strongest students.
        needsHelp: (a, b) => helpRank(b) - helpRank(a),
      };
      return state.members.slice().sort(sorters[state.sortBy] || sorters.name);
    }

    function helpRank(m) {
      if (m.help && m.help.status === 'pending') return 2;
      if (m.unresolvedErrors > 0) return 1;
      return 0;
    }

    async function removeStudent(m) {
      const ok = window.confirm(
        'Xoá ' +
          (m.displayName || m.email) +
          ' khỏi lớp?\n\nHọc sinh vẫn giữ nguyên dữ liệu học tập của mình và có thể vào lại bằng mã lớp.',
      );
      if (!ok) return;
      try {
        await room.removeMember(code, m.uid);
        state.members = state.members.filter((x) => x.uid !== m.uid);
        render();
      } catch (err) {
        window.alert('Không xoá được: ' + AM.fb.describeError(err));
      }
    }

    async function sendReply(m) {
      const text = state.replyText.trim();
      if (!text || state.replyBusy) return;
      state.replyBusy = true;
      const question = state.replyQuestion;
      try {
        await room.answerHelp(code, m.uid, text, question);
        const target = state.members.find((x) => x.uid === m.uid);
        if (target?.help && target.help.askedAt === question.askedAt && target.help.message === question.message) {
          target.help = Object.assign({}, target.help, { status: 'answered', reply: text });
        }
        state.replyFor = null;
        state.replyQuestion = null;
        state.replyText = '';
        render();
      } catch (err) {
        window.alert('Không gửi được phản hồi: ' + AM.fb.describeError(err));
        if (err.code === 'help-changed') {
          state.replyFor = null;
          state.replyQuestion = null;
          state.replyText = '';
          await load();
        }
      } finally {
        state.replyBusy = false;
      }
    }

    async function renameClass() {
      const next = window.prompt('Tên lớp mới:', state.cls.name);
      if (next === null) return;
      try {
        await room.renameClass(code, next);
        state.cls.name = next.trim();
        render();
      } catch (err) {
        window.alert('Không đổi được tên: ' + AM.fb.describeError(err));
      }
    }

    async function deleteClass() {
      const ok = window.confirm(
        'Xoá lớp "' +
          state.cls.name +
          '"?\n\n' +
          state.members.length +
          ' học sinh sẽ rời lớp. Dữ liệu học tập của các em không bị ảnh hưởng.\n\n' +
          'Hành động này không thể hoàn tác.',
      );
      if (!ok) return;
      try {
        await room.deleteClass(code);
        AM.router.navigate('#/teacher');
      } catch (err) {
        window.alert('Không xoá được lớp: ' + AM.fb.describeError(err));
      }
    }

    // --- pieces -------------------------------------------------------------

    async function copyCode(btn) {
      try {
        await window.navigator.clipboard.writeText(state.cls.code);
        btn.textContent = 'Đã sao chép';
        window.setTimeout(function () {
          btn.textContent = 'Sao chép mã';
        }, 1500);
      } catch (err) {
        window.prompt('Sao chép mã lớp:', state.cls.code);
      }
    }

    /** Lớp chưa có ai: mã lớp là thứ duy nhất cần thấy. */
    function codeCard() {
      return el(
        'section',
        { class: 'card card-dark class-code-card' },
        el(
          'div',
          {},
          el('div', { class: 'next-step-label' }, 'Mã vào lớp'),
          el('div', { class: 'class-code-big' }, state.cls.code),
          el(
            'p',
            { style: { marginTop: '0.4rem' } },
            'Viết mã này lên bảng. Học sinh mở mục "Lớp học", nhập mã là vào được lớp.',
          ),
        ),
        el('button', { class: 'btn btn-lime', onclick: (e) => copyCode(e.currentTarget) }, 'Sao chép mã'),
      );
    }

    function codeInline() {
      return el(
        'p',
        { class: 'code-inline' },
        'Mã vào lớp: ',
        el('strong', { class: 'class-code' }, state.cls.code),
        el('button', { class: 'link-btn', onclick: (e) => copyCode(e.currentTarget) }, 'Sao chép mã'),
      );
    }

    function summaryTiles() {
      const ms = state.members;
      const active7d = ms.filter(
        (m) => m.lastActiveAt && Date.now() - m.lastActiveAt.getTime() < 7 * 86400000,
      ).length;
      const diagnosed = ms.filter((m) => m.hasDiagnostic).length;
      const errors = ms.reduce((n, m) => n + (m.unresolvedErrors || 0), 0);
      return ui.statStrip(
        [
          ui.statTile(String(ms.length), 'học sinh trong lớp'),
          ui.statTile(String(active7d), 'em học trong 7 ngày qua'),
          ui.statTile(diagnosed + '/' + ms.length, 'em đã kiểm tra đầu vào'),
          ui.statTile(String(errors), 'lỗi sai chưa sửa (cả lớp)'),
        ],
        4,
      );
    }

    /** Câu hỏi học sinh gửi — việc chính của giáo viên, đặt lên đầu. */
    function helpSection() {
      const withHelp = state.members.filter((m) => m.help && m.help.message);
      if (!withHelp.length) return null;
      const pending = withHelp.filter((m) => m.help.status === 'pending');
      const answered = withHelp.filter((m) => m.help.status !== 'pending');
      return el(
        'section',
        { class: 'card help-section stack-sm' },
        el(
          'h2',
          { class: 'card-title' },
          pending.length ? 'Học sinh đang hỏi (' + pending.length + ')' : 'Câu hỏi của học sinh',
        ),
        pending.length
          ? el('div', { class: 'stack-sm' }, pending.map(helpBlock))
          : el('p', { class: 'muted-sm' }, 'Không có câu hỏi nào đang chờ.'),
        answered.length
          ? el(
              'details',
              { class: 'help-answered' },
              el('summary', {}, 'Đã trả lời (' + answered.length + ')'),
              el('div', { class: 'stack-sm' }, answered.map(helpBlock)),
            )
          : null,
      );
    }

    function helpBlock(m) {
      if (!m.help) return null;
      const pending = m.help.status === 'pending';

      const replyBox =
        state.replyFor === m.uid
          ? el(
              'div',
              { class: 'help-reply' },
              el('textarea', {
                class: 'field',
                rows: 3,
                maxlength: 1000,
                placeholder: 'Trả lời học sinh…',
                oninput: function (e) {
                  state.replyText = e.target.value;
                },
              }, state.replyText),
              el(
                'div',
                { class: 'row' },
                el(
                  'button',
                  { class: 'btn btn-primary btn-sm', onclick: () => sendReply(m) },
                  'Gửi phản hồi',
                ),
                el(
                  'button',
                  {
                    class: 'btn btn-ghost btn-sm',
                    onclick: function () {
                      state.replyFor = null;
                      state.replyQuestion = null;
                      state.replyText = '';
                      render();
                    },
                  },
                  'Huỷ',
                ),
              ),
            )
          : null;

      return el(
        'div',
        { class: U.cn('help-note', pending && 'is-pending') },
        el(
          'div',
          { class: 'row' },
          el('strong', {}, m.displayName || m.email.split('@')[0]),
          el('span', { class: 'muted-sm' }, 'hỏi ' + U.relativeTime(U.toDate(m.help.askedAt))),
        ),
        el('p', { class: 'help-message' }, m.help.message),
        m.help.reply
          ? el('p', { class: 'help-answer' }, el('strong', {}, 'Thầy cô trả lời: '), m.help.reply)
          : null,
        replyBox ||
          (pending || !m.help.reply
            ? el(
                'button',
                {
                  class: 'btn btn-primary btn-sm',
                  onclick: function () {
                    state.replyFor = m.uid;
                    state.replyQuestion = m.help;
                    state.replyText = m.help.reply || '';
                    render();
                    const ta = U.qs('.help-reply textarea', container);
                    if (ta) ta.focus();
                  },
                },
                'Trả lời',
              )
            : null),
      );
    }

    /**
     * Mỗi dòng một em. Nhận "1. Nguyễn Văn A", "Nguyễn Văn A", hoặc nguyên một dòng
     * dán từ Excel ("1<TAB>Nguyễn Văn A<TAB>01/01/2012<TAB>Kinh") — khi đó CHỈ giữ
     * cột STT và họ tên, bỏ ngày sinh / dân tộc. Dòng tiêu đề ("STT", "Họ và tên") bị bỏ qua.
     */
    function parseRosterText(text) {
      const out = [];
      String(text || '')
        .split(/\r?\n/)
        .forEach(function (line) {
          const cells = line.split('\t').map((c) => c.replace(/\s+/g, ' ').trim()).filter(Boolean);
          if (!cells.length) return;
          if (/^(stt|số\s*tt|họ\s*(và|&)?\s*tên)/i.test(cells[0]) || /^họ\s*(và|&)?\s*tên/i.test(cells[1] || '')) return;
          let no = null;
          let name;
          if (cells.length > 1 && /^\d{1,3}$/.test(cells[0])) {
            no = Number(cells[0]);
            name = cells[1];
          } else {
            const m = cells[0].match(/^(\d{1,3})[.)\-:\s]+(.+)$/);
            if (m) {
              no = Number(m[1]);
              name = m[2].trim();
            } else {
              name = cells[0];
            }
          }
          if (!name || /^\d+$/.test(name)) return;
          out.push({ no: no || (out.length ? out[out.length - 1].no + 1 : 1), name: name });
        });
      return room.cleanRoster(out);
    }

    async function importRoster() {
      const students = parseRosterText(state.importText);
      if (!students.length) {
        state.importError = 'Chưa có tên học sinh nào. Dán mỗi em một dòng.';
        return render();
      }
      state.importBusy = true;
      state.importError = null;
      render();
      try {
        state.roster = await room.saveRoster(code, students, state.importGrade || state.cls.grade);
        if (state.importGrade) state.cls.grade = state.importGrade;
        state.importText = '';
      } catch (err) {
        state.importError = AM.fb.describeError(err);
      }
      state.importBusy = false;
      render();
    }

    function importCard() {
      return ui.sectionCard(
        [U.icon('upload'), 'Nhập danh sách lớp từ sổ điểm'],
        'Dán cột "Họ và tên" (mỗi em một dòng, có thể kèm số thứ tự). Học sinh sẽ chọn đúng tên mình khi vào lớp, ' +
          'nhờ đó thầy cô biết em nào đã vào app.',
        el('textarea', {
          class: 'field',
          id: 'roster-import',
          rows: 6,
          placeholder: '1. Nguyễn Văn An\n2. Trần Thị Bình\n…',
          disabled: state.importBusy,
          oninput: function (e) {
            state.importText = e.target.value;
          },
        }, state.importText),
        el(
          'div',
          { class: 'row' },
          el('label', { class: 'muted-sm' }, 'Khối'),
          el(
            'select',
            {
              class: 'field',
              style: { width: 'auto' },
              onchange: function (e) {
                state.importGrade = Number(e.target.value) || null;
              },
            },
            el('option', { value: '' }, state.cls.grade ? C.GRADE_LABELS[state.cls.grade] : '— chọn khối —'),
            [6, 7, 8, 9].map((g) => el('option', { value: String(g), selected: state.importGrade === g || null }, C.GRADE_LABELS[g])),
          ),
          el(
            'button',
            { class: 'btn btn-primary', disabled: state.importBusy, onclick: importRoster },
            state.importBusy ? U.icon('autorenew', 'spin') : U.icon('save'),
            state.importBusy ? 'Đang lưu…' : 'Lưu danh sách',
          ),
        ),
        state.importError ? ui.banner('error', state.importError) : null,
      );
    }

    /** Sổ điểm ↔ tài khoản: bao nhiêu em đã vào app, em nào chưa. */
    function officialRosterCard() {
      if (!state.roster.length) return importCard();
      const match = room.matchRoster(state.roster, state.members);
      const missing = match.total - match.joined;
      const rows = match.rows.filter(function (r) {
        if (state.rosterFilter === 'joined') return r.members.length > 0;
        if (state.rosterFilter === 'missing') return r.members.length === 0;
        return true;
      });
      const filterBtn = (key, label) =>
        el(
          'button',
          {
            class: U.cn('ex-chip', state.rosterFilter === key && 'is-active'),
            onclick: function () {
              state.rosterFilter = key;
              render();
            },
          },
          label,
        );
      const body = rows.map(function (r) {
        const joined = r.members.length > 0;
        const dup = r.members.length > 1;
        return el(
          'tr',
          { class: joined ? null : 'is-missing' },
          el('td', { class: 'num', 'data-label': 'STT' }, String(r.no)),
          el('td', { 'data-label': 'Họ và tên' }, el('span', { class: 'roster-name' }, r.name)),
          el(
            'td',
            { 'data-label': 'Trạng thái' },
            joined ? el('span', { class: 'ok-text' }, 'Đã vào app') : el('span', { class: 'warn-text' }, 'Chưa vào app'),
            dup ? el('span', { class: 'warn-text', style: { display: 'block' } }, r.members.length + ' tài khoản cùng chọn tên này') : null,
          ),
          el(
            'td',
            { 'data-label': 'Tài khoản' },
            joined ? r.members.map((m) => el('span', { class: 'muted-sm', style: { display: 'block' } }, m.displayName || m.email)) : '—',
          ),
        );
      });
      return el(
        'section',
        { class: 'card stack-sm', id: 'official-roster' },
        el(
          'div',
          { class: 'row roster-tools' },
          el('h2', { class: 'card-title grow' }, 'Danh sách lớp theo sổ điểm'),
          el('strong', { class: 'roster-joined-count' }, match.joined + '/' + match.total + ' em đã vào app'),
        ),
        ui.bar(match.total ? match.joined / match.total : 0, 'kha'),
        el(
          'div',
          { class: 'xm-tabs' },
          filterBtn('all', 'Tất cả (' + match.total + ')'),
          filterBtn('joined', 'Đã vào (' + match.joined + ')'),
          filterBtn('missing', 'Chưa vào (' + missing + ')'),
        ),
        el(
          'div',
          { class: 'roster-wrap' },
          el(
            'table',
            { class: 'roster' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { scope: 'col', class: 'num' }, 'STT'),
                el('th', { scope: 'col' }, 'Họ và tên'),
                el('th', { scope: 'col' }, 'Trạng thái'),
                el('th', { scope: 'col' }, 'Tài khoản'),
              ),
            ),
            el('tbody', {}, body),
          ),
        ),
        match.extra.length
          ? el(
              'p',
              { class: 'muted-sm' },
              match.extra.length + ' tài khoản trong lớp chưa khớp tên nào trong sổ điểm: ' +
                match.extra.map((m) => m.displayName || m.email).join(', ') + '.',
            )
          : null,
      );
    }

    function rosterTable(members) {
      const head = el(
        'tr',
        {},
        el('th', { scope: 'col' }, 'Học sinh'),
        el('th', { scope: 'col' }, 'Kiểm tra đầu vào'),
        el('th', { scope: 'col' }, 'Chủ đề thành thạo'),
        el('th', { scope: 'col', class: 'num' }, 'Câu đã làm'),
        el('th', { scope: 'col', class: 'num' }, 'Lỗi chưa sửa'),
        el('th', { scope: 'col' }, 'Học gần nhất'),
        el('th', { scope: 'col' }, el('span', { class: 'sr-only' }, 'Thao tác')),
      );
      const rows = members.map(function (m) {
        const totalTopics = m.grade ? AM.topics.getTopicsByGrade(m.grade).length : 0;
        const ratio = totalTopics > 0 ? m.masteredTopics / totalTopics : 0;
        const pending = m.help && m.help.status === 'pending';
        const inactive = !m.lastActiveAt || Date.now() - m.lastActiveAt.getTime() > 7 * 86400000;
        return el(
          'tr',
          { class: pending ? 'is-asking' : null },
          el(
            'td',
            { 'data-label': 'Học sinh' },
            el('span', { class: 'roster-name' }, m.displayName || m.email.split('@')[0]),
            el('span', { class: 'muted-sm', style: { display: 'block' } }, m.grade ? C.GRADE_LABELS[m.grade] : 'chưa làm hồ sơ'),
            pending ? el('span', { class: 'asking-tag', style: { display: 'block' } }, 'đang hỏi bài') : null,
          ),
          el(
            'td',
            { 'data-label': 'Kiểm tra đầu vào' },
            m.hasDiagnostic ? el('span', { class: 'ok-text' }, 'Đã làm') : el('span', { class: 'warn-text' }, 'Chưa làm'),
          ),
          el(
            'td',
            { 'data-label': 'Thành thạo' },
            totalTopics > 0
              ? el('span', { class: 'roster-meter' }, ui.bar(ratio, 'kha'), el('span', {}, m.masteredTopics + '/' + totalTopics))
              : '—',
          ),
          el('td', { 'data-label': 'Câu đã làm', class: 'num' }, String(m.totalQuestions)),
          el(
            'td',
            { 'data-label': 'Lỗi chưa sửa', class: U.cn('num', m.unresolvedErrors > 0 && 'warn-text') },
            String(m.unresolvedErrors),
          ),
          el(
            'td',
            { 'data-label': 'Học gần nhất', class: inactive ? 'warn-text' : null },
            U.relativeTime(m.lastActiveAt),
          ),
          el(
            'td',
            { class: 'roster-actions' },
            el(
              'button',
              {
                class: 'icon-btn',
                title: 'Xoá ' + (m.displayName || m.email) + ' khỏi lớp',
                'aria-label': 'Xoá khỏi lớp',
                onclick: () => removeStudent(m),
              },
              U.icon('person_remove'),
            ),
          ),
        );
      });
      return el(
        'div',
        { class: 'roster-wrap' },
        el('table', { class: 'roster' }, el('thead', {}, head), el('tbody', {}, rows)),
      );
    }

    function sortBar() {
      const sortSelect = el(
        'select',
        {
          class: 'field',
          style: { width: 'auto' },
          onchange: function (e) {
            state.sortBy = e.target.value;
            render();
          },
        },
        el('option', { value: 'name' }, 'Tên A→Z'),
        el('option', { value: 'needsHelp' }, 'Cần giúp đỡ trước'),
        el('option', { value: 'lastActive' }, 'Mới học gần đây'),
        el('option', { value: 'mastered' }, 'Thành thạo nhiều nhất'),
        el('option', { value: 'xp' }, 'Điểm kinh nghiệm cao nhất'),
      );
      sortSelect.value = state.sortBy;

      return el(
        'div',
        { class: 'row roster-tools' },
        el('h2', { class: 'card-title grow' }, 'Danh sách lớp'),
        el('label', { class: 'muted-sm' }, 'Sắp xếp'),
        sortSelect,
      );
    }

    function render() {
      let body;

      if (state.loading) {
        body = loadingBlock('Đang tải lớp…');
      } else if (state.error) {
        body = el(
          'div',
          { class: 'stack-sm' },
          ui.banner('error', state.error),
          el('a', { class: 'btn btn-ghost', href: '#/teacher' }, '← Về danh sách lớp'),
        );
      } else {
        const members = sortedMembers();
        body = el(
          'div',
          { class: 'stack-sm' },
          members.length === 0 ? codeCard() : null,
          helpSection(),
          members.length ? summaryTiles() : null,
          officialRosterCard(),
          members.length === 0
            ? null
            : el('section', { class: 'card stack-sm' }, sortBar(), rosterTable(members)),
        );
      }

      const actions = [];
      if (state.cls) {
        actions.push(
          el('a', { class: 'btn btn-outline btn-sm', href: '#/exams?cls=' + encodeURIComponent(code) }, U.icon('assignment'), 'Giao đề cho lớp'),
          el(
            'button',
            { class: 'icon-btn', title: 'Đổi tên lớp', onclick: renameClass },
            U.icon('edit'),
          ),
          el(
            'button',
            { class: 'icon-btn', title: 'Xoá lớp', onclick: deleteClass },
            U.icon('delete'),
          ),
        );
      }

      U.mount(
        container,
        ui.page(
          {
            title: state.cls ? state.cls.name : 'Lớp học',
            activeRoute: '#/teacher',
            actions: actions,
          },
          el(
            'section',
            {},
            el(
              'a',
              { class: 'link-btn', href: '#/teacher', style: { display: 'inline-block' } },
              '← Danh sách lớp',
            ),
            el('h1', { class: 'page-title' }, state.cls ? state.cls.name : 'Lớp học'),
            state.cls && state.cls.grade
              ? el('p', { class: 'page-sub' }, C.GRADE_LABELS[state.cls.grade] + (state.roster.length ? ' · Sĩ số ' + state.roster.length : ''))
              : null,
            state.cls && state.members.length ? codeInline() : null,
          ),
          body,
          ui.footerNote(),
        ),
      );
    }

    render();
    void load();
    return function cleanup() {
      active = false;
      if (unwatch) unwatch();
      unwatch = null;
    };
  }

  // ===========================================================================
  // Shared bits
  // ===========================================================================

  function loadingBlock(message) {
    return el(
      'div',
      { class: 'empty' },
      el(
        'span',
        { class: 'material-symbols-outlined spin', style: { fontSize: '2.5rem' } },
        'autorenew',
      ),
      el('p', { class: 'muted' }, message),
    );
  }

  function refreshButton(onClick) {
    return el(
      'button',
      { class: 'icon-btn', title: 'Tải lại', onclick: onClick },
      U.icon('refresh'),
    );
  }

  function view(params) {
    if (!AM.auth.isTeacher()) {
      return ui.page(
        { title: 'Lớp học', activeRoute: '#/teacher', actions: [ui.homeButton()] },
        ui.empty(
          '🔒',
          'Trang dành cho giáo viên',
          'Tài khoản của bạn không có quyền quản lý lớp.',
          el('a', { class: 'btn btn-primary', href: '#/' }, 'Về trang chính'),
        ),
      );
    }

    const container = el('div', {});
    const code = params && params.class ? room.normaliseCode(params.class) : null;

    const cleanup = code ? classDetailScreen(container, code) : classListScreen(container);

    return { node: container, cleanup: typeof cleanup === 'function' ? cleanup : null };
  }

  AM.views = AM.views || {};
  AM.views.teacher = view;
})(window.AM);
